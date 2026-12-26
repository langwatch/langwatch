package providers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Anthropic states the cached tokens beside input_tokens, never inside it. The
// two shapes below are one answer, as api.anthropic.com writes it whole and
// streamed: 9,000 new tokens, 7,732 read from the cache, 1,000 written to it.
const (
	claudeCacheCounts   = `"input_tokens":9000,"cache_creation_input_tokens":1000,"cache_read_input_tokens":7732,"cache_creation":{"ephemeral_5m_input_tokens":600,"ephemeral_1h_input_tokens":400}`
	claudeCachedWhole   = `{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-4-5","content":[{"type":"text","text":"pass"}],"stop_reason":"end_turn","stop_sequence":null,"usage":{` + claudeCacheCounts + `,"output_tokens":5}}`
	claudeStartEvent    = `{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-4-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{` + claudeCacheCounts + `,"output_tokens":1}}}`
	claudeOutputDelta   = `{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":5}}`
	claudeFullDelta     = `{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{` + claudeCacheCounts + `,"output_tokens":5}}`
	converseCacheCounts = `"usage":{"inputTokens":9000,"outputTokens":5,"totalTokens":17737,"cacheReadInputTokens":7732,"cacheWriteInputTokens":1000}`
)

func claudeCachedStream(delta string) string {
	return namedSSE(claudeStartEvent,
		`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"pass"}}`,
		`{"type":"content_block_stop","index":0}`, delta, `{"type":"message_stop"}`)
}

// claudeCacheLane is one provider hosting Claude, with its own words for the
// answer above.
type claudeCacheLane struct {
	answerLane
	wholeAnswer, streamedAnswer string
}

func claudeCacheLanes(t *testing.T) map[string]claudeCacheLane {
	t.Helper()
	anthropic := answerLane{cred: domain.Credential{ProviderID: domain.ProviderAnthropic, APIKey: "k"}, model: "claude-haiku-4-5", contentType: "text/event-stream"}
	return map[string]claudeCacheLane{
		"Anthropic":                       {anthropic, claudeCachedWhole, claudeCachedStream(claudeOutputDelta)},
		"Anthropic, counts on both sides": {anthropic, claudeCachedWhole, claudeCachedStream(claudeFullDelta)},
		"Bedrock at a private endpoint": {
			answerLane{cred: vpceBedrockCred(""), model: bedrockClaude, contentType: "application/vnd.amazon.eventstream"},
			`{"output":{"message":{"role":"assistant","content":[{"text":"pass"}]}},"stopReason":"end_turn",` + converseCacheCounts + `}`,
			string(encodeFrames(t, frameStart, frameDelta("0", `{"text":"pass"}`), frameBlockStop("0"), frameStop("end_turn"),
				converseFrame{"metadata", `{` + converseCacheCounts + `,"metrics":{"latencyMs":1}}`})),
		},
	}
}

// @scenario "A streamed answer from Claude counts its prompt as the whole answer does"
func TestClaudeUsage_StreamedPromptCountMatchesTheWholeAnswer(t *testing.T) {
	routes := map[domain.RequestType]string{
		domain.RequestTypeMessages:  `"max_tokens":64,"messages":[{"role":"user","content":"grade this"}]`,
		domain.RequestTypeChat:      `"max_tokens":64,"messages":[{"role":"user","content":"grade this"}]`,
		domain.RequestTypeResponses: `"input":"grade this"`,
	}
	for name, lane := range claudeCacheLanes(t) {
		for route, fields := range routes {
			request := func(stream string) *domain.Request {
				return &domain.Request{
					Type: route, Model: lane.model,
					Body:     []byte(`{"model":"` + lane.model + `","stream":` + stream + `,` + fields + `}`),
					Resolved: &domain.ResolvedModel{ProviderID: lane.cred.ProviderID, ModelID: lane.model},
				}
			}
			t.Run(name+"/"+string(route), func(t *testing.T) {
				upstream := newRecordedUpstream(t, http.StatusOK, lane.wholeAnswer)
				resp, err := newLocalRouter(t).Dispatch(context.Background(), request("false"), lane.at(upstream.server.URL))
				require.NoError(t, err)
				assertCachedClaudeUsage(t, resp.Usage)
			})
			t.Run(name+"/"+string(route)+" streamed", func(t *testing.T) {
				assertCachedClaudeUsage(t, streamedUsage(t, lane, request("true")))
			})
		}
	}
}

func assertCachedClaudeUsage(t *testing.T, got domain.Usage) {
	t.Helper()
	assert.Equal(t, 17732, got.PromptTokens, "the prompt holds the cached tokens")
	assert.Equal(t, 17737, got.TotalTokens)
	assert.Equal(t, 9000, got.BillableInputTokens(), "the input charged at the input rate")
	assert.Equal(t, 7732, got.CacheReadTokens)
	assert.Equal(t, 1000, got.CacheCreationTokens)
	assert.Equal(t, 5, got.CompletionTokens)
}

func streamedUsage(t *testing.T, lane claudeCacheLane, req *domain.Request) domain.Usage {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", lane.contentType)
		_, _ = w.Write([]byte(lane.streamedAnswer))
	}))
	t.Cleanup(upstream.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	it, err := newLocalRouter(t).DispatchStream(ctx, req, lane.at(upstream.URL))
	require.NoError(t, err)
	t.Cleanup(func() { _ = it.Close() })
	for it.Next(ctx) {
		continue
	}
	require.NoError(t, it.Err())
	return it.Usage()
}

// A web search answers with more input than it started with: Anthropic repeats
// the running input count on message_delta, and only the last one is the bill.
//
// @scenario "A streamed web search counts the input the search added"
func TestStreamIterator_CountsTheInputAWebSearchAdded(t *testing.T) {
	iter := anthropicPassthroughIterator(
		namedSSE(`{"type":"message_start","message":{"usage":{"input_tokens":2679,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":3}}}`),
		namedSSE(`{"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"input_tokens":10682,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":510,"server_tool_use":{"web_search_requests":1}}}`))
	drain(t, iter)
	usage := iter.Usage()
	assert.Equal(t, 10682, usage.PromptTokens)
	assert.Equal(t, 11192, usage.TotalTokens)
	assert.Equal(t, 1, usage.WebSearchRequests)
}

// @scenario "A streamed answer from Claude counts its prompt as the whole answer does"
func TestStreamIterator_ADeltaWithoutCacheCountsKeepsThePrompt(t *testing.T) {
	iter := anthropicPassthroughIterator(
		namedSSE(claudeStartEvent),
		namedSSE(`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":9000,"output_tokens":5}}`))
	drain(t, iter)
	assertCachedClaudeUsage(t, iter.Usage())
}
