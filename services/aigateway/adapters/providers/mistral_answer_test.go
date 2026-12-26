package providers

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/model-providers/mistral-provider.feature

const (
	mistralThought  = `{"type":"thinking","thinking":[{"type":"text","text":"They want "},{"type":"text","text":"a greeting."}]}`
	mistralToolCall = `"tool_calls":[{"id":"abc123def","type":"function","function":{"name":"look","arguments":"{\"q\":\"file\"}"}}]`
)

// @scenario "A whole Mistral answer has its content as a string"
func TestMistral_WholeAnswerContentIsAString(t *testing.T) {
	cases := []struct{ name, message, finish, text, reasoning string }{
		{"thinking and text", `{"role":"assistant","content":[` + mistralThought + `,{"type":"text","text":"Hello "},{"type":"text","text":"there"}]}`, "stop", "Hello there", "They want a greeting."},
		{"a tool call", `{"role":"assistant","content":[` + mistralThought + `],` + mistralToolCall + `}`, "tool_calls", "", "They want a greeting."},
		{"plain text", `{"role":"assistant","content":"Hello there"}`, "stop", "Hello there", ""},
	}
	for _, tc := range cases {
		for _, baseURL := range []bool{false, true} {
			t.Run(tc.name, func(t *testing.T) {
				upstream := newMistralUpstream(t, chatWhole(tc.message, tc.finish))
				resp, err := upstream.router.Dispatch(context.Background(),
					mistralRequest(domain.RequestTypeChat, `{"messages":[{"role":"user","content":"hi"}]}`), upstream.cred(baseURL))
				require.NoError(t, err)

				message := gjson.GetBytes(resp.Body, "choices.0.message")
				assert.Equal(t, gjson.String, message.Get("content").Type, message.Raw)
				assert.Equal(t, tc.text, message.Get("content").String())
				assert.Equal(t, tc.reasoning, message.Get("reasoning").String())
				assert.Equal(t, strings.Contains(tc.message, "tool_calls"), message.Get("tool_calls.0.function.name").String() == "look")
				assert.Equal(t, tc.finish, gjson.GetBytes(resp.Body, "choices.0.finish_reason").String())
				assert.False(t, gjson.GetBytes(resp.Body, "extra_fields.raw_response").Exists())
				assert.Equal(t, 20, resp.Usage.PromptTokens)
				assert.Equal(t, 5, resp.Usage.CompletionTokens)
			})
		}
	}
}

// @scenario "The thinking in a whole Mistral answer is reasoning on every endpoint"
func TestMistral_WholeAnswerThinkingIsReasoningOnce(t *testing.T) {
	answer := chatWhole(`{"role":"assistant","content":[`+mistralThought+`,{"type":"text","text":"Hello there"}]}`, "stop")
	for kind, body := range map[domain.RequestType]string{
		domain.RequestTypeResponses: `{"input":"hi"}`,
		domain.RequestTypeMessages:  `{"max_tokens":10,"messages":[{"role":"user","content":"hi"}]}`,
	} {
		t.Run(string(kind), func(t *testing.T) {
			upstream := newMistralUpstream(t, answer)
			resp, err := upstream.router.Dispatch(context.Background(), mistralRequest(kind, body), upstream.cred(false))
			require.NoError(t, err)
			assert.Equal(t, 1, strings.Count(string(resp.Body), "They want a greeting."), string(resp.Body))
			assert.Equal(t, 1, strings.Count(string(resp.Body), "Hello there"), string(resp.Body))
			assert.Equal(t, 5, resp.Usage.CompletionTokens)
		})
	}
}

// @scenario "A failed whole call returns the server's own error"
func TestMistral_WholeErrorIsTheServersOwn(t *testing.T) {
	const body = `{"object":"error","message":"prompt is too long","type":"invalid_request_error","code":"3051"}`
	server := newRecordedUpstream(t, http.StatusUnprocessableEntity, body).server
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}, MistralBackendURL: server.URL,
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	for kind, fields := range map[domain.RequestType]string{
		domain.RequestTypeChat:      `{"messages":[{"role":"user","content":"hi"}]}`,
		domain.RequestTypeResponses: `{"input":"hi"}`,
	} {
		for _, cred := range []domain.Credential{mistralCredAt(server.URL), {ID: "mistral", ProviderID: domain.ProviderMistral, APIKey: "k"}} {
			t.Run(string(kind)+" "+cred.ID, func(t *testing.T) {
				resp, err := router.Dispatch(context.Background(), mistralRequest(kind, fields), cred)
				require.NoError(t, err)
				assert.Equal(t, http.StatusUnprocessableEntity, resp.StatusCode)
				assert.JSONEq(t, body, string(resp.Body))
			})
		}
	}
}
