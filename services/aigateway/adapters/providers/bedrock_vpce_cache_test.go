package providers

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Bedrock over a private runtime endpoint goes through the aws-sdk Converse
// lane, not bifrost. Cache markers must become Converse cache points there
// too, and the cache token counts must reach billing and the response.

const vpceCachedConverseAnswer = `{
	"output": {"message": {"role": "assistant", "content": [{"text": "pass"}]}},
	"stopReason": "end_turn",
	"usage": {"inputTokens": 40, "outputTokens": 3, "totalTokens": 3043,
		"cacheReadInputTokens": 1000, "cacheWriteInputTokens": 2000,
		"cacheDetails": [{"inputTokens": 2000, "ttl": "1h"}]}
}`

const vpceJudgeMessagesBody = `{"model":"claude-sonnet-4-5","max_tokens":64,` +
	`"tools":[{"name":"grade","description":"d","input_schema":{"type":"object"},"cache_control":{"type":"ephemeral","ttl":"1h"}}],` +
	`"system":[{"type":"text","text":"rubric","cache_control":{"type":"ephemeral","ttl":"1h"}}],` +
	`"messages":[{"role":"user","content":[` +
	`{"type":"text","text":"static examples","cache_control":{"type":"ephemeral","ttl":"1h"}},` +
	`{"type":"text","text":"trace to grade"}]}]}`

// converseRecorder answers every Converse call with answer and keeps the
// last request body.
type converseRecorder struct {
	mu     sync.Mutex
	body   string
	server *httptest.Server
}

func newConverseRecorder(t *testing.T, answer string) *converseRecorder {
	t.Helper()
	rec := &converseRecorder{}
	rec.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		rec.mu.Lock()
		rec.body = string(body)
		rec.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(rec.server.Close)
	return rec
}

func (rec *converseRecorder) sent() gjson.Result {
	rec.mu.Lock()
	defer rec.mu.Unlock()
	return gjson.Parse(rec.body)
}

func dispatchVPCEMessages(t *testing.T, rec *converseRecorder, model, body string) *domain.Response {
	t.Helper()
	cred := vpceBedrockCred(rec.server.URL)
	bfCtx := bfschemasNewCtx()
	bfReq, err := buildMessagesResponsesRequest(bfCtx, messagesRequest(body), mapProvider(cred), model)
	require.NoError(t, err)
	resp, err := (&BifrostRouter{}).dispatchMessagesTranslatedBedrockVPCE(context.Background(), bfCtx, bfReq, model, cred, rec.server.URL)
	require.NoError(t, err)
	return resp
}

// @scenario "An hour-long cache breakpoint keeps its lifetime on Bedrock"
func TestMessagesTranslated_BedrockVPCE_WritesCachePointsAfterMarkedBlocks(t *testing.T) {
	rec := newConverseRecorder(t, vpceCachedConverseAnswer)
	dispatchVPCEMessages(t, rec, bedrockSonnet, vpceJudgeMessagesBody)
	sent := rec.sent()

	tools := sent.Get("toolConfig.tools").Array()
	require.Len(t, tools, 2)
	assert.Equal(t, "grade", tools[0].Get("toolSpec.name").String())
	assert.Equal(t, "1h", tools[1].Get("cachePoint.ttl").String())

	system := sent.Get("system").Array()
	require.Len(t, system, 2)
	assert.Equal(t, "rubric", system[0].Get("text").String())
	assert.Equal(t, "default", system[1].Get("cachePoint.type").String())
	assert.Equal(t, "1h", system[1].Get("cachePoint.ttl").String())

	content := sent.Get("messages.0.content").Array()
	require.Len(t, content, 3, "one cache point, after the marked block only: %s", sent.Get("messages").Raw)
	assert.Equal(t, "static examples", content[0].Get("text").String())
	assert.Equal(t, "1h", content[1].Get("cachePoint.ttl").String())
	assert.Equal(t, "trace to grade", content[2].Get("text").String())
}

// @scenario "A Bedrock model that refuses the hour-long lifetime keeps the default one"
func TestMessagesTranslated_BedrockVPCE_ModelWithoutHourCacheKeepsDefaultLifetime(t *testing.T) {
	rec := newConverseRecorder(t, vpceCachedConverseAnswer)
	dispatchVPCEMessages(t, rec, "anthropic.claude-3-5-sonnet-20240620-v1:0", vpceJudgeMessagesBody)
	point := rec.sent().Get("system.1.cachePoint")
	require.True(t, point.Exists())
	assert.False(t, point.Get("ttl").Exists())
}

// @scenario "The fresh input-token count excludes cached tokens"
func TestMessagesTranslated_BedrockVPCE_CarriesCacheUsage(t *testing.T) {
	rec := newConverseRecorder(t, vpceCachedConverseAnswer)
	resp := dispatchVPCEMessages(t, rec, bedrockSonnet, vpceJudgeMessagesBody)

	usage := gjson.GetBytes(resp.Body, "usage")
	assert.Equal(t, int64(40), usage.Get("input_tokens").Int(), "Anthropic input_tokens exclude cache reads and writes")
	assert.Equal(t, int64(1000), usage.Get("cache_read_input_tokens").Int())
	assert.Equal(t, int64(2000), usage.Get("cache_creation_input_tokens").Int())
	assert.Equal(t, int64(2000), usage.Get("cache_creation.ephemeral_1h_input_tokens").Int())

	assert.Equal(t, 3040, resp.Usage.PromptTokens)
	assert.Equal(t, 1000, resp.Usage.CacheReadTokens)
	assert.Equal(t, 2000, resp.Usage.CacheCreationTokens)
	assert.Equal(t, 2000, resp.Usage.CacheCreation1hTokens)
}

// @scenario "Per-message cache markers on the chat dialect reach the provider instead of the default"
func TestChat_BedrockVPCE_MessageMarkersBecomeCachePointsAndUsageCarriesCache(t *testing.T) {
	rec := newConverseRecorder(t, vpceCachedConverseAnswer)
	req := &domain.Request{
		Type:  domain.RequestTypeChat,
		Model: bedrockSonnet,
		Body: []byte(`{"model":"m","messages":[` +
			`{"role":"system","content":"rubric","cache_control":{"type":"ephemeral","ttl":"1h"}},` +
			`{"role":"user","content":"trace to grade"}]}`),
	}
	cred := vpceBedrockCred(rec.server.URL)
	resp, err := (&BifrostRouter{}).dispatchBedrockVPCE(context.Background(), req, mapProvider(cred), bedrockSonnet, cred, rec.server.URL)
	require.NoError(t, err)

	sent := rec.sent()
	assert.Equal(t, "1h", sent.Get("system.1.cachePoint.ttl").String())
	assert.Len(t, sent.Get("messages.0.content").Array(), 1, "the unmarked user turn gets no cache point")

	assert.Equal(t, int64(3040), gjson.GetBytes(resp.Body, "usage.prompt_tokens").Int())
	assert.Equal(t, 1000, resp.Usage.CacheReadTokens)
	assert.Equal(t, 2000, resp.Usage.CacheCreationTokens)
	assert.Equal(t, 2000, resp.Usage.CacheCreation1hTokens)
}

// @scenario "Per-message cache markers on the chat dialect reach the provider instead of the default"
func TestChat_BedrockVPCE_ModelWithoutPromptCachingGetsNoCachePoints(t *testing.T) {
	for _, model := range []string{"openai.gpt-oss-120b-1:0", "meta.llama3-3-70b-instruct-v1:0", "mistral.mistral-large-2407-v1:0"} {
		t.Run(model, func(t *testing.T) {
			rec := newConverseRecorder(t, vpceCachedConverseAnswer)
			req := &domain.Request{
				Type:  domain.RequestTypeChat,
				Model: model,
				Body: []byte(`{"model":"m","messages":[` +
					`{"role":"system","content":"rubric","cache_control":{"type":"ephemeral","ttl":"1h"}},` +
					`{"role":"user","content":"trace to grade","cache_control":{"type":"ephemeral"}}]}`),
			}
			cred := vpceBedrockCred(rec.server.URL)
			_, err := (&BifrostRouter{}).dispatchBedrockVPCE(context.Background(), req, mapProvider(cred), model, cred, rec.server.URL)
			require.NoError(t, err)

			sent := rec.sent()
			assert.Len(t, sent.Get("system").Array(), 1, "%s", sent.Get("system").Raw)
			assert.Len(t, sent.Get("messages.0.content").Array(), 1, "%s", sent.Get("messages").Raw)
			assert.NotContains(t, sent.Raw, "cachePoint")
		})
	}
}

// @scenario "Per-message cache markers on the chat dialect reach the provider instead of the default"
func TestChat_BedrockVPCE_MappedModelTakesTheResolvedModelsCacheLifetime(t *testing.T) {
	model := "claude-sonnet-4-5"
	req := &domain.Request{
		Type:  domain.RequestTypeChat,
		Model: model,
		Body: []byte(`{"model":"m","messages":[` +
			`{"role":"system","content":"rubric","cache_control":{"type":"ephemeral","ttl":"1h"}},` +
			`{"role":"user","content":"trace to grade"}]}`),
	}
	for _, resolved := range []string{
		"amazon.nova-pro-v1:0",
		"arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-pro-v1:0",
	} {
		t.Run(resolved, func(t *testing.T) {
			rec := newConverseRecorder(t, vpceCachedConverseAnswer)
			cred := vpceBedrockCred(rec.server.URL)
			cred.DeploymentMap = map[string]string{model: resolved}
			_, err := (&BifrostRouter{}).dispatchBedrockVPCE(context.Background(), req, mapProvider(cred), model, cred, rec.server.URL)
			require.NoError(t, err)

			sent := rec.sent()
			assert.True(t, sent.Get("system.1.cachePoint").Exists(), "%s", sent.Get("system").Raw)
			assert.False(t, sent.Get("system.1.cachePoint.ttl").Exists(), "%s", sent.Get("system").Raw)
		})
	}
}

// @scenario "Per-message cache markers on the chat dialect reach the provider instead of the default"
func TestChat_BedrockVPCE_InferenceProfileARNKeepsTheModelsCachePoints(t *testing.T) {
	rec := newConverseRecorder(t, vpceCachedConverseAnswer)
	model := "claude-sonnet-4-5"
	req := &domain.Request{
		Type:  domain.RequestTypeChat,
		Model: model,
		Body: []byte(`{"model":"m","messages":[` +
			`{"role":"system","content":"rubric","cache_control":{"type":"ephemeral","ttl":"1h"}},` +
			`{"role":"user","content":"trace to grade"}]}`),
	}
	cred := vpceBedrockCred(rec.server.URL)
	cred.DeploymentMap = map[string]string{
		model: "arn:aws:bedrock:eu-central-1:123456789012:application-inference-profile/abc",
	}
	_, err := (&BifrostRouter{}).dispatchBedrockVPCE(context.Background(), req, mapProvider(cred), model, cred, rec.server.URL)
	require.NoError(t, err)

	sent := rec.sent()
	assert.Equal(t, "1h", sent.Get("system.1.cachePoint.ttl").String(), "%s", sent.Get("system").Raw)
}

// @scenario "The fresh input-token count excludes cached tokens"
func TestBedrockUsage_StreamChunkRoundTripKeepsCacheCounts(t *testing.T) {
	usage := &brtypes.TokenUsage{
		InputTokens: int32Ptr(40), OutputTokens: int32Ptr(3), TotalTokens: int32Ptr(3043),
		CacheReadInputTokens: int32Ptr(1000), CacheWriteInputTokens: int32Ptr(2000),
		CacheDetails: []brtypes.CacheDetail{{InputTokens: int32Ptr(2000), Ttl: brtypes.CacheTTLOneHour}},
	}
	assert.Equal(t, bedrockLLMUsage(usage), bedrockLLMUsage(usagePtr(bedrockUsage(usage))))
}

// @scenario "An hour-long cache breakpoint keeps its lifetime on Bedrock"
func TestMessagesTranslated_BedrockVPCE_ToolResultNeverTakesALaterBlocksMarker(t *testing.T) {
	body := `{"model":"claude-sonnet-4-5","max_tokens":64,"messages":[` +
		`{"role":"user","content":"look it up"},` +
		`{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"lookup","input":{}}]},` +
		`{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"same text"},` +
		`{"type":"text","text":"same text","cache_control":{"type":"ephemeral","ttl":"1h"}}]}]}`
	rec := newConverseRecorder(t, vpceCachedConverseAnswer)
	dispatchVPCEMessages(t, rec, bedrockSonnet, body)
	sent := rec.sent()

	kinds := converseBlockKinds(sent)
	require.Contains(t, kinds, "toolResult", "%s", sent.Get("messages").Raw)
	require.GreaterOrEqual(t, len(kinds), 2)
	assert.Equal(t, "cachePoint", kinds[len(kinds)-1], "the marker stays after the user text: %v", kinds)
	assert.Equal(t, "text:same text", kinds[len(kinds)-2], "%v", kinds)
	for i, kind := range kinds {
		if kind == "toolResult" && i+1 < len(kinds) {
			assert.NotEqual(t, "cachePoint", kinds[i+1], "no cache point after the unmarked tool result: %v", kinds)
		}
	}
}

func TestMessagesTranslated_BedrockVPCE_ArrayToolResultKeepsItsMarker(t *testing.T) {
	body := `{"model":"claude-sonnet-4-5","max_tokens":64,"messages":[` +
		`{"role":"user","content":"look it up"},` +
		`{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"lookup","input":{}}]},` +
		`{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1",` +
		`"content":[{"type":"text","text":"answer"}],"cache_control":{"type":"ephemeral"}}]}]}`
	rec := newConverseRecorder(t, vpceCachedConverseAnswer)
	dispatchVPCEMessages(t, rec, bedrockSonnet, body)
	sent := rec.sent()

	kinds := converseBlockKinds(sent)
	require.GreaterOrEqual(t, len(kinds), 2, "%s", sent.Get("messages").Raw)
	assert.Equal(t, []string{"toolResult", "cachePoint"}, kinds[len(kinds)-2:], "%v", kinds)
}

// converseBlockKinds lists the message content blocks of a Converse request in
// order: toolResult, cachePoint or text:<text>.
func converseBlockKinds(sent gjson.Result) []string {
	var kinds []string
	for _, message := range sent.Get("messages").Array() {
		for _, block := range message.Get("content").Array() {
			switch {
			case block.Get("toolResult").Exists():
				kinds = append(kinds, "toolResult")
			case block.Get("cachePoint").Exists():
				kinds = append(kinds, "cachePoint")
			case block.Get("text").Exists():
				kinds = append(kinds, "text:"+block.Get("text").String())
			}
		}
	}
	return kinds
}
