package providers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// These tests hold every converted lane to one answer: what a caller reads off
// /v1/responses must not depend on the provider that wrote it.

// answerCase is one thing a model may answer, and what the caller then reads.
type answerCase struct {
	status, reason string
	items          []string
}

var answerCases = map[string]answerCase{
	"text and a tool call": {status: "completed", items: []string{"message", "function_call"}},
	"token limit":          {status: "incomplete", reason: "max_output_tokens", items: []string{"message"}},
	"blocked":              {status: "incomplete", reason: "content_filter", items: []string{"message"}},
}

// answerLane is one way a converted request reaches a provider, with the
// provider's own words for each case, whole and streamed.
type answerLane struct {
	cred     domain.Credential
	model    string
	whole    map[string]string
	streamed map[string]string
	// contentType of the stream, an event stream unless set.
	contentType string
}

func sse(events ...string) string {
	return "data: " + strings.Join(events, "\n\ndata: ") + "\n\n"
}

// namedSSE frames events the way Anthropic does, each under its own type.
func namedSSE(events ...string) string {
	var out strings.Builder
	for _, event := range events {
		out.WriteString("event: " + gjson.Get(event, "type").String() + "\ndata: " + event + "\n\n")
	}
	return out.String()
}

func chatWhole(message, finish string) string {
	return `{"id":"c1","object":"chat.completion","created":1,"model":"m","choices":[{"index":0,"message":` + message + `,"finish_reason":"` + finish + `"}],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`
}

func deltaChunk(delta, finish string) string {
	return `{"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":` + delta + `,"finish_reason":` + finish + `}]}`
}

func chatStreamed(finish string, deltas ...string) string {
	events := make([]string, 0, len(deltas)+3)
	for _, delta := range deltas {
		events = append(events, deltaChunk(delta, "null"))
	}
	return sse(append(events, deltaChunk("{}", `"`+finish+`"`),
		`{"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`, "[DONE]")...)
}

func claudeWhole(content, stop string) string {
	return `{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-4-5","content":[` + content + `],"stop_reason":"` + stop + `","usage":{"input_tokens":20,"output_tokens":5}}`
}

func claudeStreamed(stop string, tool bool) string {
	events := []string{
		`{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-4-5","content":[],"usage":{"input_tokens":20,"output_tokens":1}}}`,
		`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
		`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Let me look."}}`,
		`{"type":"content_block_stop","index":0}`,
	}
	if tool {
		events = append(events,
			`{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_1","name":"look","input":{}}}`,
			`{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":""}}`,
			`{"type":"content_block_stop","index":1}`)
	}
	return namedSSE(append(events,
		`{"type":"message_delta","delta":{"stop_reason":"`+stop+`"},"usage":{"input_tokens":20,"output_tokens":5}}`,
		`{"type":"message_stop"}`)...)
}

func geminiAnswer(parts, finish string) string {
	return `{"candidates":[{"content":{"role":"model","parts":[` + parts + `]},"finishReason":"` + finish + `"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":5,"totalTokenCount":25}}`
}

func converseWhole(content, stop string) string {
	return `{"output":{"message":{"role":"assistant","content":[` + content + `]}},"stopReason":"` + stop + `","usage":{"inputTokens":20,"outputTokens":5,"totalTokens":25}}`
}

func converseFrames(t *testing.T, stop string, tool bool) string {
	t.Helper()
	frames := []converseFrame{frameStart, frameDelta("0", `{"text":"Let me look."}`), frameBlockStop("0")}
	if tool {
		frames = append(frames, converseFrame{"contentBlockStart", `{"contentBlockIndex":1,"start":{"toolUse":{"toolUseId":"call_1","name":"look"}}}`},
			frameDelta("1", `{"toolUse":{"input":""}}`), frameBlockStop("1"))
	}
	return string(encodeFrames(t, append(frames, frameStop(stop), converseFrame{"metadata", `{"usage":{"inputTokens":20,"outputTokens":5,"totalTokens":25},"metrics":{"latencyMs":1}}`})...))
}

const (
	chatText1    = `{"role":"assistant","content":"Let me look."}`
	chatCallPart = `"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"look","arguments":""}}]`
	claudeText   = `{"type":"text","text":"Let me look."}`
	claudeCall   = `{"type":"tool_use","id":"call_1","name":"look","input":{}}`
	geminiText   = `{"text":"Let me look."}`
	geminiCall   = `{"functionCall":{"name":"look","args":{}}}`
	converseText = `{"text":"Let me look."}`
	converseCall = `{"toolUse":{"toolUseId":"call_1","name":"look","input":{}}}`
)

func answerLanes(t *testing.T) map[string]answerLane {
	t.Helper()
	chatWholes := map[string]string{
		"text and a tool call": chatWhole(`{"role":"assistant","content":"Let me look.",`+chatCallPart+`}`, "tool_calls"),
		"token limit":          chatWhole(chatText1, "length"),
		"blocked":              chatWhole(chatText1, "content_filter"),
	}
	chatStreams := map[string]string{
		"text and a tool call": chatStreamed("tool_calls", chatText1, `{`+chatCallPart+`}`),
		"token limit":          chatStreamed("length", chatText1),
		"blocked":              chatStreamed("content_filter", chatText1),
	}
	geminiWholes := map[string]string{
		"text and a tool call": geminiAnswer(geminiText+","+geminiCall, "STOP"),
		"token limit":          geminiAnswer(geminiText, "MAX_TOKENS"),
		"blocked":              geminiAnswer(geminiText, "SAFETY"),
	}
	geminiStreams := map[string]string{}
	for name, answer := range geminiWholes {
		geminiStreams[name] = sse(answer)
	}
	vertex := map[string]string{"project_id": "p1", "region": "us-central1"}
	return map[string]answerLane{
		"custom":   {cred: domain.Credential{ProviderID: domain.ProviderCustom, APIKey: "k"}, model: "qwen3-14b", whole: chatWholes, streamed: chatStreams},
		"DeepSeek": {cred: domain.Credential{ProviderID: domain.ProviderDeepSeek, APIKey: "k"}, model: "deepseek-chat", whole: chatWholes, streamed: chatStreams},
		"Mistral":  {cred: domain.Credential{ProviderID: domain.ProviderMistral, APIKey: "k"}, model: "mistral-5-nano", whole: chatWholes, streamed: chatStreams},
		"Gemini":   {cred: domain.Credential{ProviderID: domain.ProviderGemini, APIKey: "k"}, model: "gemini-3.5-flash-lite", whole: geminiWholes, streamed: geminiStreams},
		"Vertex":   {cred: domain.Credential{ProviderID: domain.ProviderVertex, Extra: vertex}, model: "gemini-3.5-flash-lite", whole: geminiWholes, streamed: geminiStreams},
		"Anthropic": {
			cred: domain.Credential{ProviderID: domain.ProviderAnthropic, APIKey: "k"}, model: "claude-haiku-4-5",
			whole: map[string]string{
				"text and a tool call": claudeWhole(claudeText+","+claudeCall, "tool_use"),
				"token limit":          claudeWhole(claudeText, "max_tokens"),
				"blocked":              claudeWhole(claudeText, "refusal"),
			},
			streamed: map[string]string{
				"text and a tool call": claudeStreamed("tool_use", true),
				"token limit":          claudeStreamed("max_tokens", false),
				"blocked":              claudeStreamed("refusal", false),
			},
		},
		"Bedrock at a private endpoint": {
			cred: vpceBedrockCred(""), model: bedrockClaude, contentType: "application/vnd.amazon.eventstream",
			whole: map[string]string{
				"text and a tool call": converseWhole(converseText+","+converseCall, "tool_use"),
				"token limit":          converseWhole(converseText, "max_tokens"),
				"blocked":              converseWhole(converseText, "guardrail_intervened"),
			},
			streamed: map[string]string{
				"text and a tool call": converseFrames(t, "tool_use", true),
				"token limit":          converseFrames(t, "max_tokens", false),
				"blocked":              converseFrames(t, "guardrail_intervened", false),
			},
		},
	}
}

func (l answerLane) at(url string) domain.Credential {
	cred := l.cred
	cred.ID = "mp-shapes"
	cred.Extra = map[string]string{}
	for k, v := range l.cred.Extra {
		cred.Extra[k] = v
	}
	if cred.ProviderID == domain.ProviderBedrock {
		cred.Extra["bedrock_runtime_endpoint"] = url
	} else {
		cred.Extra["base_url"] = url
	}
	return cred
}

func (l answerLane) request(stream string) *domain.Request {
	return &domain.Request{
		Type: domain.RequestTypeResponses, Model: l.model,
		Body:     []byte(`{"model":"m","input":"how many cats?","stream":` + stream + `,"tools":[` + lookTool + `]}`),
		Resolved: &domain.ResolvedModel{ProviderID: l.cred.ProviderID, ModelID: l.model},
	}
}

func assertAnswer(t *testing.T, want answerCase, got gjson.Result) {
	t.Helper()
	assert.NotEmpty(t, got.Get("id").String(), got.Raw)
	assert.Equal(t, "response", got.Get("object").String())
	assert.Equal(t, want.status, got.Get("status").String(), got.Raw)
	assert.Equal(t, want.reason, got.Get("incomplete_details.reason").String(), got.Raw)
	assert.Equal(t, int64(20), got.Get("usage.input_tokens").Int(), got.Raw)
	assert.Equal(t, int64(5), got.Get("usage.output_tokens").Int(), got.Raw)

	items := got.Get("output").Array()
	kinds := make([]string, len(items))
	for i, item := range items {
		kinds[i] = item.Get("type").String()
	}
	if want.reason == "content_filter" && len(kinds) == 0 {
		return // Gemini keeps back what it had written
	}
	require.Equal(t, want.items, kinds, got.Raw)
	assert.Equal(t, "Let me look.", items[0].Get("content.0.text").String(), "the text beside a tool call stays")
	if len(items) == 2 {
		assert.Equal(t, "look", items[1].Get("name").String())
		assert.Equal(t, "{}", items[1].Get("arguments").String(), "no parameters is an empty object")
		assert.NotEmpty(t, items[1].Get("call_id").String())
	}
}

// @scenario "A converted answer reads the same from every provider"
func TestResponses_AnswerReadsTheSameFromEveryProvider(t *testing.T) {
	for name, lane := range answerLanes(t) {
		for kind, want := range answerCases {
			t.Run(name+"/"+kind, func(t *testing.T) {
				upstream := newRecordedUpstream(t, http.StatusOK, lane.whole[kind])
				resp, err := newLocalRouter(t).Dispatch(context.Background(), lane.request("false"), lane.at(upstream.server.URL))
				require.NoError(t, err)
				require.Equal(t, http.StatusOK, resp.StatusCode, string(resp.Body))
				assertAnswer(t, want, gjson.ParseBytes(resp.Body))
				assert.Equal(t, 20, resp.Usage.PromptTokens)
			})
			t.Run(name+"/"+kind+" streamed", func(t *testing.T) {
				contentType := lane.contentType
				if contentType == "" {
					contentType = "text/event-stream"
				}
				upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", contentType)
					_, _ = w.Write([]byte(lane.streamed[kind]))
				}))
				t.Cleanup(upstream.Close)
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				it, err := newLocalRouter(t).DispatchStream(ctx, lane.request("true"), lane.at(upstream.URL))
				require.NoError(t, err)
				t.Cleanup(func() { _ = it.Close() })
				events := readEvents(ctx, t, it)
				final := events[len(events)-1]
				assert.Equal(t, "response."+want.status, final.Get("type").String())
				assertAnswer(t, want, final.Get("response"))
				assertAnnounced(t, events)
				assert.Equal(t, 20, it.Usage().PromptTokens)
			})
		}
	}
}

func readEvents(ctx context.Context, t *testing.T, it domain.StreamIterator) []gjson.Result {
	t.Helper()
	var events []gjson.Result
	for it.Next(ctx) {
		event := gjson.Parse(string(it.Chunk()))
		assert.Equal(t, int64(len(events)), event.Get("sequence_number").Int())
		assert.NotContains(t, event.Raw, `"raw_request"`, "the provider's own exchange stays inside the gateway")
		events = append(events, event)
	}
	require.NoError(t, it.Err())
	require.NotEmpty(t, events)
	return events
}

// assertAnnounced checks what the OpenAI SDKs rely on: every item is added
// before anything is written to it and done before the answer ends, and the
// finished arguments of a tool call parse.
func assertAnnounced(t *testing.T, events []gjson.Result) {
	t.Helper()
	added, done := map[int64]bool{}, map[int64]bool{}
	for _, event := range events {
		index := event.Get("output_index").Int()
		switch kind := event.Get("type").String(); {
		case kind == "response.output_item.added":
			added[index] = true
		case kind == "response.output_item.done":
			done[index] = true
		case kind == "response.function_call_arguments.done":
			assert.True(t, gjson.Valid(event.Get("arguments").String()) && event.Get("arguments").String() != "", event.Raw)
		case event.Get("delta").Exists():
			assert.True(t, added[index], "written before it was announced: %s", event.Raw)
		}
	}
	assert.Equal(t, added, done, "every item that opens closes")
}
