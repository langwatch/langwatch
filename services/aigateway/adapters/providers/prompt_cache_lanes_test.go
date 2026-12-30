package providers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	bfbedrock "github.com/maximhq/bifrost/core/providers/bedrock"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// judgeMessagesBody is the Messages body an LLM judge sends: hour-long
// breakpoints on the rubric and on the static user block.
const judgeMessagesBody = `{"model":"claude-sonnet-4-5","max_tokens":64,` +
	`"system":[{"type":"text","text":"rubric","cache_control":{"type":"ephemeral","ttl":"1h"}}],` +
	`"messages":[{"role":"user","content":[` +
	`{"type":"text","text":"static examples","cache_control":{"type":"ephemeral","ttl":"1h"}},` +
	`{"type":"text","text":"trace to grade"}]}]}`

const anthropicMessageAnswer = `{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-4-5",` +
	`"content":[{"type":"text","text":"pass"}],"stop_reason":"end_turn",` +
	`"usage":{"input_tokens":5,"output_tokens":1,"cache_creation_input_tokens":2048,"cache_read_input_tokens":0}}`

// @scenario "cache_control on system message passes through untouched"
func TestAnthropicMessages_HourLongBlockMarkersReachUpstreamByteForByte(t *testing.T) {
	upstream := newRecordedUpstream(t, http.StatusOK, anthropicMessageAnswer)
	router := newTestRouter(t)

	resp, err := router.Dispatch(context.Background(), &domain.Request{
		Type:     domain.RequestTypeMessages,
		Model:    "claude-sonnet-4-5",
		Body:     []byte(judgeMessagesBody),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderAnthropic, ModelID: "claude-sonnet-4-5"},
	}, domain.Credential{
		ID:         "cred-ant",
		ProviderID: domain.ProviderAnthropic,
		APIKey:     "sk-ant",
		Extra:      map[string]string{"base_url": upstream.server.URL},
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode)

	path, sent, _, hits := upstream.snapshot()
	require.Equal(t, 1, hits)
	assert.Equal(t, "/v1/messages", path)
	if sent != judgeMessagesBody {
		t.Fatalf("the raw-forward lane must forward the breakpoints byte-for-byte:\n got: %s\nwant: %s", sent, judgeMessagesBody)
	}
	assert.Equal(t, 2048, resp.Usage.CacheCreationTokens)
}

// @scenario "OpenAI implicit prompt caching (prefix reuse) honored"
func TestOpenAIChat_PromptCacheKeyReachesUpstreamUnchanged(t *testing.T) {
	const body = `{"model":"gpt-5-mini","prompt_cache_key":"judge:project_1:evaluator_1","messages":[{"role":"system","content":"rubric"},{"role":"user","content":"trace"}]}`
	upstream := newRecordedUpstream(t, http.StatusOK,
		`{"id":"c1","object":"chat.completion","created":1,"model":"gpt-5-mini","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}`)
	router := newTestRouter(t)

	resp, err := router.Dispatch(context.Background(), &domain.Request{
		Type:     domain.RequestTypeChat,
		Model:    "openai/gpt-5-mini",
		Body:     []byte(body),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderOpenAI, ModelID: "gpt-5-mini"},
	}, domain.Credential{
		ID:         "cred-oai",
		ProviderID: domain.ProviderOpenAI,
		APIKey:     "sk-test",
		Extra:      map[string]string{"base_url": upstream.server.URL + "/v1"},
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode)

	path, sent, _, hits := upstream.snapshot()
	require.Equal(t, 1, hits)
	assert.Equal(t, "/v1/chat/completions", path)
	if sent != body {
		t.Fatalf("the raw-forward lane must forward the body byte-for-byte:\n got: %s\nwant: %s", sent, body)
	}
}

// @scenario "The fresh input-token count excludes cached tokens"
func TestAssembleAnthropicMessageBody_CarriesBedrockCacheUsage(t *testing.T) {
	const converse = `{"output":{"message":{"role":"assistant","content":[{"text":"pass"}]}},"stopReason":"end_turn",` +
		`"usage":{"inputTokens":40,"outputTokens":3,"totalTokens":3043,"cacheReadInputTokens":1000,"cacheWriteInputTokens":2000,` +
		`"cacheDetails":[{"inputTokens":2000,"ttl":"1h"}]},"metrics":{"latencyMs":10}}`
	var parsed bfbedrock.BedrockConverseResponse
	require.NoError(t, json.Unmarshal([]byte(converse), &parsed))
	bfCtx := bfschemasNewCtx()
	resp, err := parsed.ToBifrostResponsesResponse(bfCtx)
	require.NoError(t, err)

	body, err := assembleAnthropicMessageBody(bfCtx, resp, bedrockSonnet)
	require.NoError(t, err)
	usage := gjson.GetBytes(body, "usage")
	assert.Equal(t, int64(40), usage.Get("input_tokens").Int(), "Anthropic input_tokens exclude cache reads and writes")
	assert.Equal(t, int64(1000), usage.Get("cache_read_input_tokens").Int())
	assert.Equal(t, int64(2000), usage.Get("cache_creation_input_tokens").Int())
	assert.Equal(t, int64(2000), usage.Get("cache_creation.ephemeral_1h_input_tokens").Int())
	assert.Equal(t, int64(3), usage.Get("output_tokens").Int())

	gateway := extractResponsesUsage(resp, webSearchSteps{})
	assert.Equal(t, 1000, gateway.CacheReadTokens)
	assert.Equal(t, 2000, gateway.CacheCreationTokens)
	assert.Equal(t, 2000, gateway.CacheCreation1hTokens)
}
