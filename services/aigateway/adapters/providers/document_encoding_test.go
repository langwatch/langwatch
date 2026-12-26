package providers

import (
	"context"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const (
	shortBase64Document = `{"type":"document","title":"a.txt","source":{"type":"base64","media_type":"text/plain","data":"5L2g"}}`
	wordDocument        = `{"type":"document","title":"b.txt","source":{"type":"text","media_type":"text/plain","data":"aGVsbG8="}}`
)

// @scenario "An Anthropic document is read as its source states"
func TestDocumentSourceEncodingOnBedrock(t *testing.T) {
	const parts = `[{"type":"text","text":"Read."},` + shortBase64Document + `,` + wordDocument + `]`
	want := []string{"Read.", "a.txt 你", "b.txt aGVsbG8="}
	const user = `{"role":"user","content":` + parts + `}`

	for _, kind := range []domain.RequestType{domain.RequestTypeChat, domain.RequestTypeMessages} {
		t.Run("ordinary credential, "+string(kind), func(t *testing.T) {
			got, err := sendOnBifrost(t, bedrockRequest(kind, claudeID, user))
			require.NoError(t, err)
			assert.Equal(t, [][]string{want}, got)
		})
	}

	t.Run("private endpoint, chat", func(t *testing.T) {
		bfReq, _, err := buildChatRequest(context.Background(), bedrockRequest(domain.RequestTypeChat, claudeID, user), bfschemas.Bedrock, claudeID)
		require.NoError(t, err)
		_, messages, err := mapBedrockMessages(context.Background(), bfReq.Input, converseModelFor(claudeID, claudeID))
		require.NoError(t, err)
		assert.Equal(t, []string{"Read.", "document 你", "document aGVsbG8="}, describeBlocks(t, messages[0].Content))
	})

	t.Run("private endpoint, messages", func(t *testing.T) {
		messages := converseMessagesOf(t, claudeID, user)
		assert.Equal(t, []string{"Read.", "document 你", "document aGVsbG8="}, describeBlocks(t, messages[0].Content))
	})
}

// @scenario "A file sent to /v1/messages reaches Mistral as a document"
func TestMistral_MessagesDocumentSourceEncoding(t *testing.T) {
	eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
		t.Helper()
		sent, err := sentToMistral(t, mistralSend{
			kind: domain.RequestTypeMessages, model: "mistral-5-nano", stream: stream, baseURL: baseURL,
			fields: `"max_tokens":9,"messages":[{"role":"user","content":[` + shortBase64Document + `,` + wordDocument + `]}]`,
		})
		require.NoError(t, err)
		assert.Equal(t, "data:text/plain;base64,5L2g", gjson.Get(sent, "messages.0.content.0.document_url").String())
		assert.Equal(t, "data:text/plain;base64,YUdWc2JHOD0=", gjson.Get(sent, "messages.1.content.0.document_url").String(), sent)
	})
}

// @scenario "A base URL on Mistral's own API gets the limit under Mistral's name"
func TestMistral_LimitOnABaseURLOfItsOwn(t *testing.T) {
	bodyFor := func(t *testing.T, baseURL string, kind domain.RequestType, limits string) string {
		t.Helper()
		cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k", Extra: map[string]string{"base_url": baseURL}}
		req := &domain.Request{Type: kind, Model: "m", Body: []byte(`{"model":"m",` + limits + `,"messages":[{"role":"user","content":"hi"}]}`)}
		bfCtx := bfschemas.NewBifrostContext(context.Background(), time.Time{})
		chat := mistralChat{bfCtx: bfCtx, cred: cred, asked: req.Body}
		if kind == domain.RequestTypeMessages {
			converted, err := buildMessagesResponsesRequest(bfCtx, req, bfschemas.VLLM, "m")
			require.NoError(t, err)
			bfReq, err := chatFromResponses(context.Background(), converted)
			require.NoError(t, err)
			chat = messagesCall{bfCtx: bfCtx, req: req, model: "m", cred: cred}.mistralChat(bfReq)
		} else {
			bfReq, _, err := buildChatRequest(context.Background(), req, bfschemas.VLLM, "m")
			require.NoError(t, err)
			chat.bfReq, chat.inbound = bfReq, req.Body
		}
		require.NoError(t, chat.settle(context.Background()))
		if len(chat.bfReq.RawRequestBody) > 0 {
			return string(chat.bfReq.RawRequestBody)
		}
		wire, err := chat.converted(context.Background())
		require.NoError(t, err)
		return string(wire)
	}

	for _, own := range []string{"https://api.mistral.ai/v1", "https://API.eu.mistral.ai", "https://api.mistral.ai./v1", "https://codestral.mistral.ai:443/v1"} {
		for limits, want := range map[string]int64{
			`"max_completion_tokens":20`:                   20,
			`"max_completion_tokens":20,"max_tokens":10`:   20,
			`"max_completion_tokens":null,"max_tokens":10`: 10,
		} {
			sent := bodyFor(t, own, domain.RequestTypeChat, limits)
			assert.Equal(t, want, gjson.Get(sent, "max_tokens").Int(), sent)
			assert.False(t, gjson.Get(sent, "max_completion_tokens").Exists(), sent)
		}
		sent := bodyFor(t, own, domain.RequestTypeMessages, `"max_tokens":64`)
		assert.Equal(t, int64(64), gjson.Get(sent, "max_tokens").Int(), sent)
		assert.False(t, gjson.Get(sent, "max_completion_tokens").Exists(), sent)
	}
	for _, other := range []string{"https://mistral.example.com", "https://notmistral.ai/v1", "https://api.mistral.ai.example.com"} {
		assert.JSONEq(t, `{"model":"m","max_completion_tokens":20,"max_tokens":10,"messages":[{"role":"user","content":"hi"}]}`,
			bodyFor(t, other, domain.RequestTypeChat, `"max_completion_tokens":20,"max_tokens":10`))
		assert.Equal(t, int64(64), gjson.Get(bodyFor(t, other, domain.RequestTypeMessages, `"max_tokens":64`), "max_completion_tokens").Int())
	}
}
