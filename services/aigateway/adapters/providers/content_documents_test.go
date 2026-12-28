package providers

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/bytedance/sonic"
	bfopenai "github.com/maximhq/bifrost/core/providers/openai"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/messages-translation.feature

const (
	twoTextDocument = `{"type":"document","source":{"type":"content","content":[{"type":"text","text":"First line."},{"type":"text","text":"Second line."}]}}`
	askedToolCall   = `{"role":"user","content":"Read it."},{"role":"assistant","content":[{"type":"tool_use","id":"c1","name":"read","input":{}}]}`
)

// translatedTarget is a provider /v1/messages is translated for, behind a
// local stand-in that records the request it gets.
type translatedTarget struct {
	cred  domain.Credential
	model string
}

func translatedTargets() map[string]*translatedTarget {
	return map[string]*translatedTarget{
		"Gemini":                   {domain.Credential{ProviderID: domain.ProviderGemini, APIKey: "k"}, "gemini-3.5-flash-lite"},
		"OpenAI behind a base URL": {domain.Credential{ProviderID: domain.ProviderOpenAI, APIKey: "k"}, "gpt-5.6-terra"},
		"Azure":                    {domain.Credential{ProviderID: domain.ProviderAzure, APIKey: "k", Extra: map[string]string{"endpoint": ""}}, "gpt-5.6-terra"},
		"custom":                   {domain.Credential{ProviderID: domain.ProviderCustom, APIKey: "k"}, "qwen3-14b"},
		"DeepSeek":                 {domain.Credential{ProviderID: domain.ProviderDeepSeek, APIKey: "k"}, "deepseek-v4.1-flash"},
	}
}

// sentForMessages sends an Anthropic conversation to the target, whole or
// streamed, and returns the body the stand-in got ("" when none was sent).
func sentForMessages(t *testing.T, target *translatedTarget, stream bool, messages string) (string, error) {
	t.Helper()
	upstream := newRecordedUpstream(t, http.StatusOK, `{}`)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	cred := target.cred
	cred.ID = "mp-" + string(cred.ProviderID)
	cred.Extra = map[string]string{"base_url": upstream.server.URL}
	if _, ok := target.cred.Extra["endpoint"]; ok {
		cred.Extra["endpoint"] = upstream.server.URL
	}
	req := &domain.Request{
		Type: domain.RequestTypeMessages, Model: target.model,
		Body:     fmt.Appendf(nil, `{"model":%q,"max_tokens":100,"stream":%t,"messages":[%s]}`, target.model, stream, messages),
		Resolved: &domain.ResolvedModel{ProviderID: cred.ProviderID, ModelID: target.model},
	}
	if stream {
		_, err = router.DispatchStream(context.Background(), req, cred)
	} else {
		_, err = router.Dispatch(context.Background(), req, cred)
	}
	if _, body, _, hits := upstream.snapshot(); hits > 0 {
		return body, nil
	}
	return "", err
}

// eachTranslatedRoute runs a check on every target, whole and streamed.
func eachTranslatedRoute(t *testing.T, check func(t *testing.T, target *translatedTarget, stream bool)) {
	t.Helper()
	for name, target := range translatedTargets() {
		for _, stream := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s stream=%t", name, stream), func(t *testing.T) { check(t, target, stream) })
		}
	}
}

// assertSentInOrder checks that the body carries each text, in this order,
// and no file in place of a document.
func assertSentInOrder(t *testing.T, sent string, texts ...string) {
	t.Helper()
	rest := sent
	for _, text := range texts {
		at := strings.Index(rest, text)
		require.GreaterOrEqual(t, at, 0, "%q is sent after the text before it: %s", text, sent)
		rest = rest[at+len(text):]
	}
	assert.NotContains(t, sent, `"input_file"`, sent)
	assert.NotContains(t, sent, `"type":"file"`, sent)
}

/** @scenario "A document given as text blocks reaches every translated provider as its text" */
func TestContentDocumentReachesEveryTranslatedProvider(t *testing.T) {
	t.Run("in a user message", func(t *testing.T) {
		eachTranslatedRoute(t, func(t *testing.T, target *translatedTarget, stream bool) {
			t.Helper()
			sent, err := sentForMessages(t, target, stream, `{"role":"user","content":[`+twoTextDocument+`,{"type":"text","text":"Sum it up."}]}`)
			require.NoError(t, err)
			assertSentInOrder(t, sent, "First line.", "Second line.", "Sum it up.")
		})
	})

	t.Run("in a tool result", func(t *testing.T) {
		eachTranslatedRoute(t, func(t *testing.T, target *translatedTarget, stream bool) {
			t.Helper()
			sent, err := sentForMessages(t, target, stream, askedToolCall+`,{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[`+twoTextDocument+`]}]}`)
			require.NoError(t, err)
			assertSentInOrder(t, sent, "First line.", "Second line.")
			assert.NotContains(t, sent, "could not be passed on", sent)
		})
	})

	t.Run("on OpenAI's own Responses API", func(t *testing.T) {
		bfCtx := bfschemas.NewBifrostContext(context.Background(), time.Time{})
		req := bedrockRequest(domain.RequestTypeMessages, "gpt-5.6-terra", `{"role":"user","content":[`+twoTextDocument+`]}`)
		bfReq, err := buildMessagesResponsesRequest(bfCtx, req, bfschemas.OpenAI, "gpt-5.6-terra")
		require.NoError(t, err)
		wire, err := sonic.Marshal(bfopenai.ToOpenAIResponsesRequest(bfCtx, bfReq))
		require.NoError(t, err)
		assertSentInOrder(t, gjson.GetBytes(wire, "input").Raw, `"input_text","text":"First line."`, `"input_text","text":"Second line."`)
	})
}

/** @scenario "A document given as text blocks with a title and a context sends its text without them" */
func TestContentDocumentWithTitleAndContextSendsItsText(t *testing.T) {
	const titled = `{"type":"document","title":"Memo","context":"Written by ACME.","source":{"type":"content","content":"Only line."}}`
	eachTranslatedRoute(t, func(t *testing.T, target *translatedTarget, stream bool) {
		t.Helper()
		sent, err := sentForMessages(t, target, stream, `{"role":"user","content":[`+titled+`,{"type":"text","text":"Sum it up."}]}`)
		require.NoError(t, err)
		assertSentInOrder(t, sent, "Only line.", "Sum it up.")
		assert.NotContains(t, sent, "Memo")
		assert.NotContains(t, sent, "Written by ACME.")
	})
}

/** @scenario "Bedrock and Mistral carry an image in a document in a tool result" */
func TestContentDocumentToolImageReachesBedrockAndMistral(t *testing.T) {
	const result = `{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[{"type":"document","source":{"type":"content","content":[{"type":"text","text":"Chart:"},` + redSource + `]}}]}]}`

	got, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID, anthropicToolCall+`,`+result))
	require.NoError(t, err)
	assert.Equal(t, []string{"c1> Chart:", "c1> png red"}, got[2])

	eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
		t.Helper()
		sent, err := sentToMistral(t, mistralSend{kind: domain.RequestTypeMessages, model: "mistral-5-nano", stream: stream, baseURL: baseURL,
			fields: `"max_tokens":300,"messages":[` + anthropicToolCall + `,` + result + `]`})
		require.NoError(t, err)
		assert.Equal(t, "Chart:", gjson.Get(sent, "messages.2.content.0.text").String(), sent)
		assert.Equal(t, "data:image/png;base64,cmVk", gjson.Get(sent, "messages.2.content.1.image_url.url").String(), sent)
	})
}

/** @scenario "An image in a document given as content blocks reaches the model" */
func TestContentDocumentImageIsSent(t *testing.T) {
	const withImage = `{"type":"document","source":{"type":"content","content":[{"type":"text","text":"Chart:"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}}`
	eachTranslatedRoute(t, func(t *testing.T, target *translatedTarget, stream bool) {
		t.Helper()
		sent, err := sentForMessages(t, target, stream, `{"role":"user","content":[`+withImage+`]}`)
		require.NoError(t, err)
		assertSentInOrder(t, sent, "Chart:", "iVBORw0KGgo=")
	})
}

/** @scenario "A document given as content blocks that cannot be carried is refused by name" */
func TestContentDocumentThatCannotBeCarriedIsRefused(t *testing.T) {
	cases := []struct{ name, messages, says string }{
		{"an empty list", `{"role":"user","content":[{"type":"text","text":"Hi"},{"type":"document","source":{"type":"content","content":[]}}]}`,
			"messages.0.content.1: the document has no content"},
		{"empty text", `{"role":"user","content":[{"type":"document","source":{"type":"content","content":""}}]}`,
			"messages.0.content.0: the document has no content"},
		{"no content at all", `{"role":"user","content":[{"type":"document","source":{"type":"content"}}]}`,
			"messages.0.content.0: the document has no content"},
		{"a block other than text or image", `{"role":"user","content":[{"type":"document","source":{"type":"content","content":[{"type":"text","text":"a"},{"type":"tool_use","id":"x","name":"y","input":{}}]}}]}`,
			`messages.0.content.0.source.content.1: a document's content holds only text and image blocks, not "tool_use"`},
		{"an image in a document in a tool result", askedToolCall + `,{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[{"type":"document","source":{"type":"content","content":[{"type":"text","text":"Chart:"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgo="}}]}}]}]}`,
			"messages.2.content.0.content.0.source.content.1: an image inside a document in a tool result cannot be passed on to this model; send the image in a user message"},
		{"a text block without text", `{"role":"user","content":[{"type":"document","source":{"type":"content","content":[{"type":"text","text":"a"},{"type":"text"}]}}]}`,
			"messages.0.content.0.source.content.1: the text block has no text"},
		{"an image without a source", `{"role":"user","content":[{"type":"document","source":{"type":"content","content":[{"type":"image"}]}}]}`,
			"messages.0.content.0.source.content.0: the image has no data or URL"},
		{"an image given by file id", `{"role":"user","content":[{"type":"document","source":{"type":"content","content":[{"type":"image","source":{"type":"file","file_id":"file_1"}}]}}]}`,
			"messages.0.content.0.source.content.0: the image has no data or URL"},
		{"in a tool result", askedToolCall + `,{"role":"user","content":[{"type":"tool_result","tool_use_id":"c1","content":[{"type":"document","source":{"type":"content","content":[]}}]}]}`,
			"messages.2.content.0.content.0: the document has no content"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			eachTranslatedRoute(t, func(t *testing.T, target *translatedTarget, stream bool) {
				t.Helper()
				sent, err := sentForMessages(t, target, stream, c.messages)
				assert.Empty(t, sent, "nothing is sent")
				var refusal *domain.UpstreamError
				require.ErrorAs(t, err, &refusal)
				assert.Equal(t, http.StatusBadRequest, refusal.StatusCode)
				assert.Equal(t, "invalid_request_error", gjson.GetBytes(refusal.Body, "error.type").String())
				assert.Equal(t, c.says, gjson.GetBytes(refusal.Body, "error.message").String())
				assert.True(t, domain.IsNotDialed(err), "a refusal before dialing says nothing about the provider")
			})
		})
	}
}

/** @scenario "A document given as content blocks that cannot be carried is refused by name" */
func TestContentDocumentRefusalIsTheSameOnBedrockAndMistral(t *testing.T) {
	const empty = `{"role":"user","content":[{"type":"text","text":"Hi"},{"type":"document","source":{"type":"content","content":[]}}]}`
	const says = "messages.0.content.1: the document has no content"

	_, err := sendOnBifrost(t, bedrockRequest(domain.RequestTypeMessages, claudeID, empty))
	var refusal *domain.UpstreamError
	require.ErrorAs(t, err, &refusal)
	assert.Equal(t, http.StatusBadRequest, refusal.StatusCode)
	assert.Equal(t, says, gjson.GetBytes(refusal.Body, "error.message").String())
	assert.True(t, domain.IsNotDialed(err))

	eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
		t.Helper()
		sent, err := sentToMistral(t, mistralSend{kind: domain.RequestTypeMessages, model: "mistral-5-nano", stream: stream, baseURL: baseURL,
			fields: `"max_tokens":300,"messages":[` + empty + `]`})
		require.Empty(t, sent)
		require.ErrorAs(t, err, &refusal)
		assert.Equal(t, http.StatusBadRequest, refusal.StatusCode)
		assert.Equal(t, says, gjson.GetBytes(refusal.Body, "error.message").String())
		assert.True(t, domain.IsNotDialed(err))
	})
}
