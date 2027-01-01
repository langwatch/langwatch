package providers

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// @scenario "A translated content document reaches the provider as text"
// @scenario "A translated content document with an unsupported block is refused"
func TestMessagesTranslated_ContentDocument(t *testing.T) {
	cases := []struct {
		provider      domain.ProviderID
		model, answer string
	}{
		{domain.ProviderOpenAI, "gpt-5.6-terra", `{"id":"chatcmpl-1","object":"chat.completion","created":1,"model":"gpt-5.6-terra","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}`},
		{domain.ProviderGemini, "gemini-3.5-flash-lite", `{"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":1,"totalTokenCount":4}}`},
		{domain.ProviderCustom, "qwen3-14b", `{"id":"chatcmpl-1","object":"chat.completion","created":1,"model":"local-model","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}`},
	}
	for _, tc := range cases {
		t.Run(string(tc.provider), func(t *testing.T) {
			upstream := newRecordedUpstream(t, http.StatusOK, tc.answer)
			router, err := NewBifrostRouter(context.Background(), BifrostOptions{
				Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"},
			})
			require.NoError(t, err)
			t.Cleanup(router.Close)
			cred := domain.Credential{ID: "content-doc", ProviderID: tc.provider, APIKey: "test", Extra: map[string]string{"base_url": upstream.server.URL}}
			request := func(content string) *domain.Request {
				body := fmt.Sprintf(`{"model":%q,"max_tokens":50,"messages":[{"role":"user","content":[{"type":"text","text":"before-document"},{"type":"document","title":"notes","source":{"type":"content","content":%s}},{"type":"text","text":"after-document"}]}]}`, tc.model, content)
				return &domain.Request{Type: domain.RequestTypeMessages, Model: tc.model, Body: []byte(body), Resolved: &domain.ResolvedModel{ProviderID: tc.provider, ModelID: tc.model}}
			}
			resp, err := router.Dispatch(context.Background(), request(`[{"type":"text","text":"first-document-part"},{"type":"text","text":"second-document-part"}]`), cred)
			require.NoError(t, err)
			require.Equal(t, http.StatusOK, resp.StatusCode, string(resp.Body))
			_, sent, _, hits := upstream.snapshot()
			assert.Equal(t, 1, hits)
			assert.Contains(t, sent, "first-document-part")
			assert.Contains(t, sent, "second-document-part")
			assert.Contains(t, sent, "before-document")
			assert.Contains(t, sent, "after-document")
			assert.Less(t, strings.Index(sent, "before-document"), strings.Index(sent, "first-document-part"))
			assert.Less(t, strings.Index(sent, "first-document-part"), strings.Index(sent, "second-document-part"))
			assert.Less(t, strings.Index(sent, "second-document-part"), strings.Index(sent, "after-document"))

			_, err = router.Dispatch(context.Background(), request(`[{"type":"text","text":"kept"},{"type":"unsupported_document_part"}]`), cred)
			require.Error(t, err)
			var upstreamErr *domain.UpstreamError
			require.ErrorAs(t, err, &upstreamErr)
			assert.Equal(t, http.StatusBadRequest, upstreamErr.StatusCode)
			assert.Contains(t, err.Error(), "document")
			_, _, _, hits = upstream.snapshot()
			assert.Equal(t, 1, hits, "a partially unsupported document must not reach the provider")
		})
	}
}
