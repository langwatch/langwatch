package providers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/cache-token-telemetry.feature

// @scenario "A cached prompt on Vertex AI keeps its cached count in the chat answer"
func TestVertexChat_GeminiKeepsTheCachedTokenCount(t *testing.T) {
	upstream := newRecordedUpstream(t, http.StatusOK, `{"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}],`+
		`"usageMetadata":{"promptTokenCount":10000,"cachedContentTokenCount":8000,"candidatesTokenCount":500,"totalTokenCount":10500}}`)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	resp, err := router.Dispatch(context.Background(), &domain.Request{
		Type: domain.RequestTypeChat, Model: "vertex_ai/gemini-2.5-flash",
		Body:     []byte(`{"model":"gemini-2.5-flash","messages":[{"role":"user","content":"hi"}]}`),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderVertex, ModelID: "gemini-2.5-flash"},
	}, domain.Credential{
		ID: "mp-vertex", ProviderID: domain.ProviderVertex,
		Extra: map[string]string{"project_id": "p1", "region": "us-central1", "base_url": upstream.server.URL},
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode, string(resp.Body))

	assertCachedChatUsage(t, resp.Body, resp.Usage, 0)
}

// Bifrost pins Google's host for Claude on Vertex, so this reads the answer
// with the converter its Vertex provider calls instead of a local stand-in.
//
// @scenario "A cached prompt on Vertex AI keeps its cached count in the chat answer"
func TestVertexChat_ClaudeKeepsTheCachedTokenCount(t *testing.T) {
	var answer bfanthropic.AnthropicMessageResponse
	require.NoError(t, json.Unmarshal([]byte(`{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-4-5",`+
		`"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn",`+
		`"usage":{"input_tokens":1000,"cache_read_input_tokens":8000,"cache_creation_input_tokens":1000,"output_tokens":500}}`), &answer))

	chat := answer.ToBifrostChatResponse(bfschemas.NewBifrostContext(context.Background(), time.Now().Add(time.Minute)))
	body, err := json.Marshal(chat)
	require.NoError(t, err)

	assertCachedChatUsage(t, body, extractUsage(chat), 1000)
}

// assertCachedChatUsage expects 10000 prompt tokens, 8000 of them read from
// the cache and the given count written to it, and 500 completion tokens.
func assertCachedChatUsage(t *testing.T, body []byte, metered domain.Usage, written int) {
	t.Helper()
	usage := gjson.GetBytes(body, "usage")
	assert.Equal(t, int64(10000), usage.Get("prompt_tokens").Int(), usage.Raw)
	assert.Equal(t, int64(500), usage.Get("completion_tokens").Int(), usage.Raw)
	assert.Equal(t, int64(8000), usage.Get("prompt_tokens_details.cached_tokens").Int(), usage.Raw)
	assert.Equal(t, int64(written), usage.Get("prompt_tokens_details.cache_write_tokens").Int(), usage.Raw)
	assert.Equal(t, 2000-written, metered.BillableInputTokens())
	assert.Equal(t, 8000, metered.CacheReadTokens)
	assert.Equal(t, written, metered.CacheCreationTokens)
}
