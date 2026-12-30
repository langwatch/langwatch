package providers

import (
	"strings"
	"testing"

	bfbedrock "github.com/maximhq/bifrost/core/providers/bedrock"
	bfutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// hourCacheBody follows Claude Code's markers: hour-long on tools and system,
// with a shorter one ahead only in history.
const hourCacheBody = `{
  "model": "claude-sonnet-5-5", "max_tokens": 10,
  "tools": [{
    "name": "Bash", "description": "Run.", "input_schema": {"type": "object", "properties": {"z": {}, "a": {}}},
    "cache_control": {"type": "ephemeral", "ttl": "1h"}
  }],
  "system": [{"type": "text", "text": "sys", "cache_control": {"type": "ephemeral", "ttl": "1h"}}],
  "messages": [
    {"role": "user", "content": [{"type": "text", "text": "one", "cache_control": {"type": "ephemeral", "ttl": "1h"}}]},
    {"role": "assistant", "content": "two"},
    {"role": "user", "content": [{"type": "text", "text": "three", "cache_control": {"type": "ephemeral"}}]}
  ]
}`

const bedrockSonnet4 = "eu.anthropic.claude-sonnet-4-20250514-v1:0"

// converseFromMessages is the Converse body Bedrock gets for a /v1/messages request.
func converseFromMessages(t *testing.T, model, body string) gjson.Result {
	t.Helper()
	bfCtx := bfschemasNewCtx()
	bfReq, err := buildMessagesResponsesRequest(bfCtx, messagesRequest(body), bfschemas.Bedrock, model)
	require.NoError(t, err)
	converse, err := bfbedrock.ToBedrockResponsesRequest(bfCtx, bfReq)
	require.NoError(t, err)
	encoded, err := bfutils.MarshalSorted(converse)
	require.NoError(t, err)
	return gjson.ParseBytes(encoded)
}

// @scenario "An hour-long cache breakpoint keeps its lifetime on Bedrock"
func TestHourCache_SetsHourOnTheMatchingCachePoints(t *testing.T) {
	body := converseFromMessages(t, bedrockSonnet, hourCacheBody)

	assert.Equal(t, "1h", body.Get("toolConfig.tools.1.cachePoint.ttl").String())
	assert.Equal(t, "1h", body.Get("system.1.cachePoint.ttl").String())
	assert.Equal(t, "1h", body.Get("messages.0.content.1.cachePoint.ttl").String())
	require.True(t, body.Get("messages.2.content.1.cachePoint").Exists())
	assert.False(t, body.Get("messages.2.content.1.cachePoint.ttl").Exists())
	assert.Equal(t, "default", body.Get("system.1.cachePoint.type").String())
}

// judgeCacheBody is an LLM judge's shape: a marked rubric in system, a marked
// static user block, then the per-call text with no marker.
const judgeCacheBody = `{
  "model": "claude-sonnet-4-5", "max_tokens": 10,
  "system": [{"type": "text", "text": "rubric", "cache_control": {"type": "ephemeral", "ttl": "1h"}}],
  "messages": [
    {"role": "user", "content": [
      {"type": "text", "text": "static examples", "cache_control": {"type": "ephemeral", "ttl": "1h"}},
      {"type": "text", "text": "trace to grade"}
    ]}
  ]
}`

// @scenario "An hour-long cache breakpoint keeps its lifetime on Bedrock"
func TestHourCache_JudgeBreakpointsLandAfterTheMarkedBlocksOnly(t *testing.T) {
	body := converseFromMessages(t, bedrockSonnet, judgeCacheBody)

	system := body.Get("system").Array()
	require.Len(t, system, 2)
	assert.Equal(t, "rubric", system[0].Get("text").String())
	assert.Equal(t, "1h", system[1].Get("cachePoint.ttl").String())

	content := body.Get("messages.0.content").Array()
	require.Len(t, content, 3, "one cache point, after the marked block only")
	assert.Equal(t, "static examples", content[0].Get("text").String())
	assert.Equal(t, "1h", content[1].Get("cachePoint.ttl").String())
	assert.Equal(t, "trace to grade", content[2].Get("text").String())
	assert.False(t, content[2].Get("cachePoint").Exists())
}

// @scenario "An hour-long cache breakpoint keeps its lifetime on Bedrock"
func TestHourCache_KeepsMidConversationSystemBreakpoint(t *testing.T) {
	body := converseFromMessages(t, bedrockSonnet, `{"model": "m", "max_tokens": 10, "messages": [
		{"role": "user", "content": "one"},
		{"role": "system", "content": [{
			"type": "text", "text": "note", "cache_control": {"type": "ephemeral", "ttl": "1h"}
		}]}
	]}`)
	assert.False(t, body.Get("system").Exists())
	assert.Equal(t, "1h", body.Get("messages.0.content.2.cachePoint.ttl").String())
}

// @scenario "A Bedrock model that refuses the hour-long lifetime keeps the default one"
func TestHourCache_DroppedForModelsThatRefuseIt(t *testing.T) {
	const marked = `{"model": "m", "max_tokens": 10,
		"tools": [{"name": "look", "description": "Look.", "input_schema": {"type": "object"}, "cache_control": {"type": "ephemeral", "ttl": "1h"}}],
		"system": [{"type": "text", "text": "sys", "cache_control": {"type": "ephemeral", "ttl": "1h"}}],
		"messages": [
			{"role": "user", "content": "look"},
			{"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "look", "input": {}}]},
			{"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": [
				{"type": "text", "text": "seen", "cache_control": {"type": "ephemeral", "ttl": "1h"}}
			], "cache_control": {"type": "ephemeral", "ttl": "5m"}}]}
		]}`
	for _, model := range []string{bedrockSonnet4, "eu.amazon.nova-lite-v1:0"} {
		t.Run(model, func(t *testing.T) {
			body := converseFromMessages(t, model, marked)
			assert.True(t, body.Get("system.1.cachePoint").Exists())
			assert.NotContains(t, body.Raw, `"ttl"`)
		})
	}
}

// responsesConverse is the Converse body Bedrock gets for a /v1/responses request.
func responsesConverse(t *testing.T, model, body string) string {
	t.Helper()
	router, sent := newBedrockStandIn(t)
	_, err := router.Dispatch(t.Context(), &domain.Request{
		Type: domain.RequestTypeResponses, Model: model, Body: []byte(body),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderBedrock, ModelID: model},
	}, ordinaryBedrock)
	require.NoError(t, err)
	require.Len(t, sent.bodies, 1)
	encoded, err := bfutils.MarshalSorted(sent.bodies[0])
	require.NoError(t, err)
	return string(encoded)
}

// @scenario "A Responses request keeps a cache lifetime only on Bedrock models that take it"
func TestCacheLifetime_OnResponsesFollowsTheModel(t *testing.T) {
	const marked = `{"model": "m",
		"tools": [{"type": "function", "name": "look", "parameters": {"type": "object"}, "cache_control": {"type": "ephemeral", "ttl": "TTL"}}],
		"input": [
			{"role": "system", "content": [{"type": "input_text", "text": "sys", "cache_control": {"type": "ephemeral", "ttl": "TTL"}}]},
			{"role": "user", "content": [{"type": "input_text", "text": "look", "cache_control": {"type": "ephemeral", "ttl": "TTL"}}]},
			{"type": "function_call", "call_id": "c1", "name": "look", "arguments": "{}", "cache_control": {"type": "ephemeral", "ttl": "TTL"}},
			{"type": "function_call_output", "call_id": "c1", "output": [
				{"type": "input_text", "text": "seen", "cache_control": {"type": "ephemeral", "ttl": "TTL"}}
			], "cache_control": {"type": "ephemeral", "ttl": "TTL"}}
		]}`
	cases := []struct {
		model, ttl string
		kept       bool
	}{
		{"eu.amazon.nova-lite-v1:0", "5m", false},
		{"eu.amazon.nova-lite-v1:0", "1h", false},
		{"anthropic.claude-opus-4-1-20250805-v1:0", "1h", false},
		{bedrockSonnet, "1h", true},
	}
	for _, tc := range cases {
		t.Run(tc.model+" "+tc.ttl, func(t *testing.T) {
			sent := responsesConverse(t, tc.model, strings.ReplaceAll(marked, "TTL", tc.ttl))
			assert.Equal(t, "default", gjson.Get(sent, "system.1.cachePoint.type").String(), sent)
			assert.Equal(t, "default", gjson.Get(sent, "messages.0.content.1.cachePoint.type").String(), sent)
			assert.Equal(t, tc.kept, strings.Contains(sent, `"ttl"`), sent)
		})
	}
}

// @scenario "A chat request keeps an hour-long cache breakpoint only on Bedrock models that take it"
func TestHourCache_OnChatFollowsTheModel(t *testing.T) {
	const chatBody = `{"model": "m", "messages": [
		{"role": "system", "content": [{"type": "text", "text": "sys", "cache_control": {"type": "ephemeral", "ttl": "1h"}}]},
		{"role": "user", "content": "hi"}
	]}`
	for model, ttl := range map[string]string{bedrockSonnet: "1h", bedrockSonnet4: ""} {
		t.Run(model, func(t *testing.T) {
			req := &domain.Request{Type: domain.RequestTypeChat, Body: []byte(chatBody)}
			bfReq, _, err := buildChatRequest(t.Context(), req, bfschemas.Bedrock, model)
			require.NoError(t, err)
			converse, err := bfbedrock.ToBedrockChatCompletionRequest(bfschemasNewCtx(), bfReq)
			require.NoError(t, err)
			encoded, err := bfutils.MarshalSorted(converse)
			require.NoError(t, err)
			point := gjson.GetBytes(encoded, "system.1.cachePoint")
			assert.True(t, point.Exists())
			assert.Equal(t, ttl, point.Get("ttl").String())
			assert.JSONEq(t, chatBody, string(req.Body), "a fallback credential gets the caller's own request")
		})
	}
}

// @scenario "Hour-long cache writes on the translated lane are counted apart"
func TestExtractUsage_CountsHourLongWritesOnChat(t *testing.T) {
	usage := extractUsage(&bfschemas.BifrostChatResponse{Usage: &bfschemas.BifrostLLMUsage{
		PromptTokens: 900,
		PromptTokensDetails: &bfschemas.ChatPromptTokensDetails{
			CachedWriteTokens:       800,
			CachedWriteTokenDetails: &bfschemas.ChatCachedWriteTokenDetails{CachedWriteTokens5m: 200, CachedWriteTokens1h: 600},
		},
	}})
	assert.Equal(t, 800, usage.CacheCreationTokens)
	assert.Equal(t, 600, usage.CacheCreation1hTokens)
}

// @scenario "Hour-long cache writes on the translated lane are counted apart"
func TestExtractResponsesUsage_CountsHourLongWrites(t *testing.T) {
	usage := extractResponsesUsage(&bfschemas.BifrostResponsesResponse{Usage: &bfschemas.ResponsesResponseUsage{
		InputTokens: 900,
		InputTokensDetails: &bfschemas.ResponsesResponseInputTokens{
			CachedWriteTokens: 800,
			CachedWriteTokenDetails: &bfschemas.ChatCachedWriteTokenDetails{
				CachedWriteTokens5m: 200, CachedWriteTokens1h: 600,
			},
		},
	}}, webSearchSteps{})
	assert.Equal(t, 800, usage.CacheCreationTokens)
	assert.Equal(t, 600, usage.CacheCreation1hTokens)
}

// @scenario "A Bedrock model that refuses the hour-long lifetime keeps the default one"
func TestBedrockModelTakesHourCache(t *testing.T) {
	for model, want := range map[string]bool{
		"eu.anthropic.claude-sonnet-5-5":                                   true,
		"eu.anthropic.claude-opus-5-5":                                     true,
		"eu.anthropic.claude-haiku-5-5":                                    true,
		"eu.anthropic.claude-opus-5":                                       true,
		"eu.anthropic.claude-haiku-4-5-20251001-v1:0":                      true,
		"eu.anthropic.claude-sonnet-4-5-20250929-v1:0":                     true,
		"anthropic.claude-opus-4-8":                                        true,
		"anthropic.claude-opus-4-1-20250805-v1:0":                          false,
		"eu.anthropic.claude-sonnet-4-20250514-v1:0":                       false,
		"eu.anthropic.claude-3-7-sonnet-20250219-v1:0":                     false,
		"anthropic.claude-3-5-haiku-20241022-v1:0":                         false,
		"eu.amazon.nova-lite-v1:0":                                         false,
		"arn:aws:bedrock:eu-central-1:1:application-inference-profile/abc": false,
	} {
		assert.Equal(t, want, bedrockModelTakesHourCache(model), model)
	}
}

// @scenario "Hour-long cache writes on the translated lane are counted apart"
func TestTranslatedStream_CountsHourLongWrites(t *testing.T) {
	iter := &anthropicTranslatedStreamIterator{framer: newAnthropicStreamFramer("", "m")}
	iter.consume(&bfschemas.BifrostResponsesStreamResponse{Response: &bfschemas.BifrostResponsesResponse{
		Usage: &bfschemas.ResponsesResponseUsage{
			InputTokens: 900,
			InputTokensDetails: &bfschemas.ResponsesResponseInputTokens{
				CachedWriteTokens:       800,
				CachedWriteTokenDetails: &bfschemas.ChatCachedWriteTokenDetails{CachedWriteTokens1h: 600},
			},
		},
	}})
	assert.Equal(t, 800, iter.Usage().CacheCreationTokens)
	assert.Equal(t, 600, iter.Usage().CacheCreation1hTokens)
}

// @scenario "An hour-long cache breakpoint keeps its lifetime on Bedrock"
func TestHourCache_FollowsTheModelBehindADeploymentName(t *testing.T) {
	body := []byte(judgeCacheBody)
	cred := domain.Credential{ProviderID: domain.ProviderBedrock, DeploymentMap: map[string]string{"grader": bedrockSonnet, "drafter": bedrockSonnet4}}
	ctx := withCredential(t.Context(), cred)

	kept, err := withAcceptedCacheLifetimes(ctx, policyTarget{provider: bfschemas.Bedrock, model: "grader"}, body)
	require.NoError(t, err)
	assert.JSONEq(t, judgeCacheBody, string(kept))

	removed, err := withAcceptedCacheLifetimes(ctx, policyTarget{provider: bfschemas.Bedrock, model: "drafter"}, body)
	require.NoError(t, err)
	assert.NotContains(t, string(removed), `"ttl"`)
}

// @scenario "An hour-long cache breakpoint keeps its lifetime on Bedrock"
func TestHourCache_RemovedFromAnEscapedMarker(t *testing.T) {
	body := strings.ReplaceAll(judgeCacheBody, "cache_control", `cache_\u0063ontrol`)

	converse := converseFromMessages(t, bedrockSonnet4, body)

	assert.True(t, converse.Get("system.1.cachePoint").Exists())
	assert.NotContains(t, converse.Raw, "ttl")
}
