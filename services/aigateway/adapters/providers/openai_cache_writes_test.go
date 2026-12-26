package providers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/trace-propagation.feature

const (
	chatCacheUsage = `"usage":{"prompt_tokens":12000,"completion_tokens":5,"total_tokens":12005,` +
		`"prompt_tokens_details":{"cached_tokens":4000,"cache_write_tokens":7000}}`
	responsesCacheUsage = `"usage":{"input_tokens":12000,"output_tokens":5,"total_tokens":12005,` +
		`"input_tokens_details":{"cached_tokens":4000,"cache_write_tokens":7000,` +
		`"cache_write_tokens_details":{"ttl_30m_tokens":7000,"ttl_12h_tokens":0}}}`
	responsesCacheAnswer = `{"id":"r1","object":"response","status":"completed","model":"gpt-6-luna","output":[],` +
		responsesCacheUsage + `}`
)

// @scenario "OpenAI cache writes are metered apart from fresh input"
func TestOpenAI_CacheWritesAreMeteredApart(t *testing.T) {
	cases := []struct {
		name    string
		reqType domain.RequestType
		body    string
		answer  string
		usageAt string
	}{
		{
			name: "chat", reqType: domain.RequestTypeChat,
			body: `{"model":"gpt-6-luna","messages":[{"role":"user","content":"hi"}]}`,
			answer: `{"id":"c1","object":"chat.completion","model":"gpt-6-luna","choices":[{"index":0,` +
				`"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],` + chatCacheUsage + `}`,
			usageAt: "usage.prompt_tokens_details",
		},
		{
			name: "streamed chat", reqType: domain.RequestTypeChat,
			body: `{"model":"gpt-6-luna","stream":true,"messages":[{"role":"user","content":"hi"}]}`,
			answer: `data: {"id":"c1","object":"chat.completion.chunk","model":"gpt-6-luna","choices":[{"index":0,"delta":{"content":"ok"}}]}` + "\n\n" +
				`data: {"id":"c1","object":"chat.completion.chunk","model":"gpt-6-luna","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}` + "\n\n" +
				`data: {"id":"c1","object":"chat.completion.chunk","model":"gpt-6-luna","choices":[],` + chatCacheUsage + "}\n\ndata: [DONE]\n\n",
			usageAt: "usage.prompt_tokens_details",
		},
		{
			name: "responses", reqType: domain.RequestTypeResponses,
			body: `{"model":"gpt-6-luna","input":"hi"}`, answer: responsesCacheAnswer,
			usageAt: "usage.input_tokens_details",
		},
		{
			name: "streamed responses", reqType: domain.RequestTypeResponses,
			body:    `{"model":"gpt-6-luna","stream":true,"input":"hi"}`,
			answer:  `data: {"type":"response.completed","sequence_number":1,"response":` + responsesCacheAnswer + "}\n\n",
			usageAt: "response.usage.input_tokens_details",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			usage, answer := dispatchToAnswer(t, tc.reqType, tc.body, tc.answer)

			assert.Equal(t, 1000, usage.BillableInputTokens())
			assert.Equal(t, 4000, usage.CacheReadTokens)
			assert.Equal(t, 7000, usage.CacheCreationTokens)
			details := gjson.GetBytes(answer, tc.usageAt)
			assert.Equal(t, int64(4000), details.Get("cached_tokens").Int(), string(answer))
			assert.Equal(t, int64(7000), details.Get("cache_write_tokens").Int(), string(answer))
		})
	}
}

// dispatchToAnswer sends a request to a vendor that answers with the given
// body, and returns the metered usage and the last body the caller reads.
func dispatchToAnswer(t *testing.T, reqType domain.RequestType, body, answer string) (domain.Usage, []byte) {
	t.Helper()
	streamed := strings.HasPrefix(answer, "data: ")
	vendor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		contentType := "application/json"
		if streamed {
			contentType = "text/event-stream"
		}
		w.Header().Set("Content-Type", contentType)
		_, _ = io.WriteString(w, answer)
	}))
	t.Cleanup(vendor.Close)
	router := newTestRouter(t)
	req := &domain.Request{
		Type: reqType, Model: "openai/gpt-6-luna", Body: []byte(body),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderOpenAI, ModelID: "gpt-6-luna"},
	}
	cred := domain.Credential{
		ID: "cred-oai", ProviderID: domain.ProviderOpenAI, APIKey: "sk-test",
		Extra: map[string]string{"base_url": vendor.URL + "/v1"},
	}
	if !streamed {
		resp, err := router.Dispatch(context.Background(), req, cred)
		require.NoError(t, err)
		return resp.Usage, resp.Body
	}
	stream, err := router.DispatchStream(context.Background(), req, cred)
	require.NoError(t, err)
	var last []byte
	for stream.Next(context.Background()) {
		last = append([]byte(nil), stream.Chunk()...)
	}
	require.NoError(t, stream.Err())
	return stream.Usage(), last
}
