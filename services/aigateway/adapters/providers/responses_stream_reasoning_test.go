package providers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/responses-every-provider.feature

// claudeBlock is one content block of a streamed Claude answer.
type claudeBlock struct{ start, deltas string }

func thinkingBlock(text, signature string) claudeBlock {
	return claudeBlock{
		start: `{"type":"thinking","thinking":"","signature":""}`,
		deltas: fmt.Sprintf(`{"type":"thinking_delta","thinking":%q}`, text) + "\n" +
			fmt.Sprintf(`{"type":"signature_delta","signature":%q}`, signature),
	}
}

func redactedBlock(data string) claudeBlock {
	return claudeBlock{start: fmt.Sprintf(`{"type":"redacted_thinking","data":%q}`, data)}
}

func answerText(text string) claudeBlock {
	deltas := ""
	if text != "" {
		deltas = fmt.Sprintf(`{"type":"text_delta","text":%q}`, text)
	}
	return claudeBlock{start: `{"type":"text","text":""}`, deltas: deltas}
}

var weatherToolBlock = claudeBlock{
	start:  `{"type":"tool_use","id":"toolu_1","name":"get_weather","input":{}}`,
	deltas: `{"type":"input_json_delta","partial_json":"{\"city\":\"Paris\"}"}`,
}

// claudeStream is the Anthropic Messages stream of an answer made of blocks.
func claudeStream(stop string, blocks ...claudeBlock) string {
	var b strings.Builder
	event := func(kind, data string) { fmt.Fprintf(&b, "event: %s\ndata: %s\n\n", kind, data) }
	event("message_start", `{"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-4-5","content":[],"stop_reason":null,"usage":{"input_tokens":7,"output_tokens":1}}}`)
	for i, block := range blocks {
		event("content_block_start", fmt.Sprintf(`{"type":"content_block_start","index":%d,"content_block":%s}`, i, block.start))
		for delta := range strings.SplitSeq(block.deltas, "\n") {
			if delta != "" {
				event("content_block_delta", fmt.Sprintf(`{"type":"content_block_delta","index":%d,"delta":%s}`, i, delta))
			}
		}
		event("content_block_stop", fmt.Sprintf(`{"type":"content_block_stop","index":%d}`, i))
	}
	event("message_delta", fmt.Sprintf(`{"type":"message_delta","delta":{"stop_reason":%q},"usage":{"output_tokens":20}}`, stop))
	event("message_stop", `{"type":"message_stop"}`)
	return b.String()
}

// claudeAPI answers every call with script, and keeps the bodies it got.
func claudeAPI(t *testing.T, script string) (*httptest.Server, func() [][]byte) {
	t.Helper()
	var mu sync.Mutex
	var bodies [][]byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, body)
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, script)
	}))
	t.Cleanup(server.Close)
	return server, func() [][]byte {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(bodies)
	}
}

const weatherTool = `"tools":[{"type":"function","name":"get_weather","parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}]`

// streamedItems are the items one streamed answer announced, finished and
// ended with.
type streamedItems struct {
	added, done []gjson.Result
	output      gjson.Result
}

// streamClaudeResponses streams one /v1/responses call to Claude on the
// Anthropic API and returns its items.
func streamClaudeResponses(t *testing.T, server *httptest.Server, input string) streamedItems {
	t.Helper()
	cred := domain.Credential{ID: "a", ProviderID: domain.ProviderAnthropic, APIKey: "k", Extra: map[string]string{"base_url": server.URL}}
	const model = "claude-haiku-4-5"
	body := `{"model":"m","stream":true,"reasoning":{"effort":"high"},` + weatherTool + `,"input":` + input + `}`
	iter, err := newLocalRouter(t).DispatchStream(context.Background(), &domain.Request{
		Type: domain.RequestTypeResponses, Model: model, Body: []byte(body),
		Resolved: &domain.ResolvedModel{ProviderID: cred.ProviderID, ModelID: model},
	}, cred)
	require.NoError(t, err)
	defer func() { _ = iter.Close() }()
	var got streamedItems
	for iter.Next(context.Background()) {
		event := gjson.ParseBytes(iter.Chunk())
		switch event.Get("type").String() {
		case "response.output_item.added":
			got.added = append(got.added, event.Get("item"))
		case "response.output_item.done":
			got.done = append(got.done, event.Get("item"))
		case "response.completed":
			got.output = event.Get("response.output")
		}
	}
	require.NoError(t, iter.Err())
	require.True(t, got.output.Exists(), "the stream ends with response.completed")
	return got
}

// shapeOf names an item by its type, and a reasoning item by what it carries.
func shapeOf(item gjson.Result) string {
	switch item.Get("type").String() {
	case "reasoning":
		if data := item.Get("encrypted_content").String(); data != "" {
			return "reasoning(redacted " + data + ")"
		}
		if item.Get("status").String() != "completed" {
			return "reasoning(not completed)"
		}
		return fmt.Sprintf("reasoning(%s|%s)", item.Get("content.0.text").String(), item.Get("content.0.signature").String())
	case "message":
		return "message(" + item.Get("content.#.text").Raw + ")"
	default:
		return item.Get("type").String()
	}
}

// fieldsOf reads the same fields of every item.
func fieldsOf(items []gjson.Result, fields ...string) []string {
	out := make([]string, len(items))
	for i, item := range items {
		for _, field := range fields {
			out[i] += field + "=" + item.Get(field).String() + " "
		}
	}
	return out
}

func shapesOf(items []gjson.Result) []string {
	shapes := make([]string, len(items))
	for i, item := range items {
		shapes[i] = shapeOf(item)
	}
	return shapes
}

// @scenario "Streamed Claude reasoning goes back signed with the tool result"
func TestResponsesStream_ClaudeReasoningEndsAsASignedReasoningItem(t *testing.T) {
	for name, tc := range map[string]struct {
		script string
		want   []string
	}{
		"reasoning, then a tool call": {
			claudeStream("tool_use", thinkingBlock("Paris needs a tool", "sig-1"), weatherToolBlock),
			[]string{"reasoning(Paris needs a tool|sig-1)", "function_call"},
		},
		"reasoning without a tool call": {
			claudeStream("end_turn", thinkingBlock("easy", "sig-1"), answerText("Sunny")),
			[]string{"reasoning(easy|sig-1)", `message(["Sunny"])`},
		},
		"two reasoning items": {
			claudeStream("tool_use", thinkingBlock("first", "sig-1"), answerText("Let me check"), thinkingBlock("second", "sig-2"), weatherToolBlock),
			[]string{"reasoning(first|sig-1)", `message(["Let me check"])`, "reasoning(second|sig-2)", "function_call"},
		},
		"redacted reasoning": {
			claudeStream("tool_use", redactedBlock("opaque-1"), weatherToolBlock),
			[]string{"reasoning(redacted opaque-1)", "function_call"},
		},
		"an empty message and no reasoning": {
			claudeStream("tool_use", answerText(""), weatherToolBlock),
			[]string{"message([])", "function_call"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			server, _ := claudeAPI(t, tc.script)
			got := streamClaudeResponses(t, server, `"Weather in Paris?"`)
			output := got.output.Array()
			assert.Equal(t, tc.want, shapesOf(output), "response.completed: %s", got.output.Raw)
			assert.Equal(t, tc.want, shapesOf(got.done), "output_item.done events")
			assert.Equal(t, fieldsOf(output, "id", "status"), fieldsOf(got.done, "id", "status"), "output_item.done carries the item of response.completed")
			assert.Equal(t, fieldsOf(got.done, "id", "type"), fieldsOf(got.added, "id", "type"), "output_item.added announces the item output_item.done ends")
		})
	}
}

// @scenario "Streamed Claude reasoning goes back signed with the tool result"
func TestResponsesStream_ClaudeReasoningGoesBackBeforeTheToolCall(t *testing.T) {
	server, bodies := claudeAPI(t, claudeStream("tool_use", thinkingBlock("Paris needs a tool", "sig-1"), weatherToolBlock))
	first := streamClaudeResponses(t, server, `"Weather in Paris?"`)

	items := []json.RawMessage{json.RawMessage(`{"role":"user","content":"Weather in Paris?"}`)}
	for _, item := range first.output.Array() {
		items = append(items, json.RawMessage(item.Raw))
	}
	items = append(items, json.RawMessage(`{"type":"function_call_output","call_id":"toolu_1","output":"Sunny, 21C"}`))
	input, err := json.Marshal(items)
	require.NoError(t, err)
	streamClaudeResponses(t, server, string(input))

	sent := bodies()
	require.Len(t, sent, 2)
	assistant := gjson.GetBytes(sent[1], `messages.#(role=="assistant")`)
	require.True(t, assistant.Exists(), "%s", sent[1])
	assert.Equal(t, "thinking", assistant.Get("content.0.type").String(), "the assistant turn starts with the thinking block: %s", assistant.Raw)
	assert.Equal(t, "Paris needs a tool", assistant.Get("content.0.thinking").String())
	assert.Equal(t, "sig-1", assistant.Get("content.0.signature").String())
	assert.Equal(t, "tool_use", assistant.Get("content.1.type").String())
}
