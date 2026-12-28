package providers

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/model-providers/mistral-provider.feature

// @scenario "A file sent to /v1/messages reaches Mistral as a document"
func TestMistral_MessagesDocumentsAreSentAsDocuments(t *testing.T) {
	const pdf = `{"type":"document","title":"document.pdf","source":{"type":"base64","media_type":"application/pdf","data":"JVBERi0xLjQK"}}`
	cases := []struct{ name, messages, want string }{
		{
			"a PDF", `[{"role":"user","content":[` + pdf + `]}]`,
			`[{"role":"user","content":[` + mistralPDF + `]}]`,
		},
		{
			"a PDF by URL", `[{"role":"user","content":[{"type":"document","source":{"type":"url","url":"https://x.test/a.pdf"}}]}]`,
			`[{"role":"user","content":[{"type":"document_url","document_url":"https://x.test/a.pdf"}]}]`,
		},
		{
			"a title with a slash", `[{"role":"user","content":[{"type":"document","title":"Invoices 2024/2025","source":{"type":"url","url":"https://x.test/get?id=1"}}]}]`,
			`[{"role":"user","content":[{"type":"document_url","document_url":"https://x.test/get?id=1","document_name":"Invoices 2024/2025"}]}]`,
		},
		{
			"an uploaded file in a tool result",
			`[{"role":"assistant","content":[{"type":"tool_use","id":"abc123def","name":"f","input":{}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"abc123def","content":[{"type":"document","title":"a.pdf","source":{"type":"file","file_id":"` + mistralUpload + `"}}]}]}]`,
			`[{"role":"assistant","tool_calls":[{"index":0,"type":"function","id":"abc123def","function":{"name":"f","arguments":"{}"}}]},{"role":"tool","content":[{"type":"file","file_id":"` + mistralUpload + `"}],"tool_call_id":"abc123def"}]`,
		},
		{
			"a text document", `[{"role":"user","content":[{"type":"document","title":"a.txt","source":{"type":"text","media_type":"text/plain","data":"hello there"}}]}]`,
			`[{"role":"user","content":[{"type":"document_url","document_url":"data:text/plain;base64,aGVsbG8gdGhlcmU=","document_name":"a.txt"}]}]`,
		},
		{
			"a PDF in a tool result",
			`[{"role":"user","content":"hi"},{"role":"assistant","content":[{"type":"tool_use","id":"abc123def","name":"f","input":{}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"abc123def","content":[` + pdf + `]}]}]`,
			`[{"role":"user","content":"hi"},{"role":"assistant","tool_calls":[{"index":0,"type":"function","id":"abc123def","function":{"name":"f","arguments":"{}"}}]},{"role":"tool","content":[` + mistralPDF + `],"tool_call_id":"abc123def"}]`,
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
				t.Helper()
				sent, err := sentToMistral(t, mistralSend{
					kind: domain.RequestTypeMessages, model: "mistral-5-nano", stream: stream, baseURL: baseURL,
					fields: `"max_tokens":300,"messages":` + c.messages,
				})
				require.NoError(t, err)
				assert.Equal(t, c.want, gjson.Get(sent, "messages").Raw)
			})
		})
	}
}

// @scenario "An attachment Mistral cannot read is refused with the reason"
func TestMistral_MessagesRefuseUnreadableAttachments(t *testing.T) {
	eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
		t.Helper()
		sent, err := sentToMistral(t, mistralSend{
			kind: domain.RequestTypeMessages, model: "mistral-5-nano", stream: stream, baseURL: baseURL,
			fields: `"max_tokens":300,"messages":[{"role":"user","content":[{"type":"document","title":"a.pdf","source":{"type":"file","file_id":"file_1"}}]}]`,
		})
		require.Empty(t, sent)
		var refusal *domain.UpstreamError
		require.ErrorAs(t, err, &refusal)
		assert.Equal(t, http.StatusBadRequest, refusal.StatusCode)
		assert.Equal(t, "invalid_request_error", gjson.GetBytes(refusal.Body, "error.type").String())
		assert.True(t, domain.IsNotDialed(err), "a refusal before dialing never counts for the slot")
	})
}

// @scenario "A named tool choice reaches Mistral as that tool"
func TestMistral_NamedToolChoiceIsKept(t *testing.T) {
	const (
		look  = `{"type":"function","function":{"name":"look","parameters":{"type":"object","properties":{}}}}`
		store = `{"type":"function","function":{"name":"store","parameters":{"type":"object","properties":{}}}}`
		want  = `{"type":"function","function":{"name":"store"}}`
	)
	cases := []struct {
		kind          domain.RequestType
		fields, tools string
	}{
		{domain.RequestTypeChat, `"tools":[` + look + `,` + store + `],"tool_choice":` + want + `,"messages":[{"role":"user","content":"hi"}]`, `["look","store"]`},
		{domain.RequestTypeMessages, `"max_tokens":300,"tools":[{"name":"look","input_schema":{"type":"object","properties":{}}},{"name":"store","input_schema":{"type":"object","properties":{}}}],"tool_choice":{"type":"tool","name":"store"},"messages":[{"role":"user","content":"hi"}]`, `["look","store"]`},
		{domain.RequestTypeResponses, `"tools":[{"type":"function","name":"look","parameters":{"type":"object","properties":{}}},{"type":"function","name":"store","parameters":{"type":"object","properties":{}}}],"tool_choice":{"type":"function","name":"store"},"input":"hi"`, `["store"]`},
	}
	for _, c := range cases {
		t.Run(string(c.kind), func(t *testing.T) {
			eachMistralRoute(t, func(t *testing.T, stream, baseURL bool) {
				t.Helper()
				sent, err := sentToMistral(t, mistralSend{kind: c.kind, model: "mistral-5-nano", fields: c.fields, stream: stream, baseURL: baseURL})
				require.NoError(t, err)
				assert.JSONEq(t, want, gjson.Get(sent, "tool_choice").Raw)
				assert.JSONEq(t, c.tools, gjson.Get(sent, "tools.#.function.name").Raw)
			})
		})
	}
}

// @scenario "A named tool choice reaches Mistral as that tool"
func TestMistral_ChatWithANamedToolIsSentExactly(t *testing.T) {
	const fields = `"messages":[{"role":"user","content":"hi"}],"tools":[{"type":"function","function":{"name":"look","parameters":{"type":"object"}}}],"tool_choice":{"type":"function","function":{"name":"look"}}`
	sent, err := sentToMistral(t, mistralSend{kind: domain.RequestTypeChat, model: "mistral-5-nano", fields: fields})
	require.NoError(t, err)
	want := `{"model":"mistral-5-nano","tool_choice":{"type":"function","function":{"name":"look"}},"messages":[{"role":"user","content":"hi"}],"tools":[{"type":"function","function":{"name":"look","parameters":{"type":"object","properties":{}}}}]}`
	if sent != want {
		t.Errorf("sent %s, want %s", sent, want)
	}
}
