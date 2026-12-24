package providers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// streamChat sends chat deltas through the conversion and returns the events.
func streamChat(t *testing.T, finish string, deltas ...string) []gjson.Result {
	t.Helper()
	ch := make(chan *bfschemas.BifrostStreamChunk, len(deltas)+1)
	send := func(raw string) {
		chunk := &bfschemas.BifrostChatResponse{}
		require.NoError(t, json.Unmarshal([]byte(raw), chunk), raw)
		ch <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: chunk}
	}
	for _, delta := range deltas {
		send(deltaChunk(delta, "null"))
	}
	send(deltaChunk("{}", `"`+finish+`"`))
	close(ch)
	return readEvents(context.Background(), t, newTranslatedResponsesIterator(ch, "m"))
}

func callsOf(final gjson.Result) []string {
	var calls []string
	for _, item := range final.Get("response.output").Array() {
		if item.Get("type").String() == "function_call" {
			calls = append(calls, item.Get("call_id").String()+" "+item.Get("name").String()+" "+item.Get("arguments").String())
		}
	}
	return calls
}

// @scenario "Several tool calls in one streamed chunk all arrive"
func TestResponsesChatStream_KeepsEveryToolCall(t *testing.T) {
	cases := map[string][]string{
		"in one chunk": {
			`{"tool_calls":[{"index":0,"id":"a","function":{"name":"look","arguments":"{\"q\":1}"}},{"index":1,"id":"b","function":{"name":"find","arguments":"{\"q\":2}"}}]}`,
		},
		"in turns": {
			`{"tool_calls":[{"index":0,"id":"a","function":{"name":"look","arguments":""}},{"index":1,"id":"b","function":{"name":"find","arguments":""}}]}`,
			`{"tool_calls":[{"index":1,"function":{"arguments":"{\"q\":2}"}}]}`,
			`{"tool_calls":[{"index":0,"function":{"arguments":"{\"q\":1}"}}]}`,
		},
		"all numbered 0": {
			`{"tool_calls":[{"index":0,"id":"a","function":{"name":"look","arguments":"{\"q\":1}"}}]}`,
			`{"tool_calls":[{"index":0,"id":"b","function":{"name":"find","arguments":"{\"q\":2}"}}]}`,
		},
		"named after their first arguments": {
			`{"tool_calls":[{"index":0,"id":"a","function":{"arguments":"{\"q\""}}]}`,
			`{"tool_calls":[{"index":0,"function":{"name":"look","arguments":":1}"}},{"index":1,"id":"b","function":{"name":"find","arguments":"{\"q\":2}"}}]}`,
		},
	}
	for name, deltas := range cases {
		t.Run(name, func(t *testing.T) {
			events := streamChat(t, "tool_calls", deltas...)
			assert.Equal(t, []string{`a look {"q":1}`, `b find {"q":2}`}, callsOf(events[len(events)-1]))
			assertAnnounced(t, events)
		})
	}
}

// @scenario "A converted answer reads the same from every provider"
func TestResponsesChatStream_ReasoningAndRefusalAreItems(t *testing.T) {
	events := streamChat(t, "stop", `{"reasoning":"17 * 23 "}`, `{"reasoning":"= 391"}`, `{"content":"391"}`)
	output := events[len(events)-1].Get("response.output").Array()
	require.Len(t, output, 2)
	assert.Equal(t, "reasoning", output[0].Get("type").String())
	assert.Equal(t, "17 * 23 = 391", output[0].Get("content.0.text").String())
	assert.Equal(t, "391", output[1].Get("content.0.text").String())
	assertAnnounced(t, events)

	events = streamChat(t, "stop", `{"refusal":"I cannot "}`, `{"refusal":"help."}`)
	assert.Equal(t, "message", events[len(events)-1].Get("response.output.0.type").String())
	assert.Equal(t, "I cannot help.", events[len(events)-1].Get("response.output.0.content.0.refusal").String())
	assertAnnounced(t, events)

	whole := gjson.ParseBytes(publicWireBody(responsesFromChat(chatAnswerOf(t, `{"role":"assistant","content":"391","reasoning":"17 * 23 = 391"}`))))
	assert.Equal(t, "17 * 23 = 391", whole.Get("output.0.content.0.text").String(), whole.Raw)
	assert.Equal(t, "391", whole.Get("output.1.content.0.text").String())
	whole = gjson.ParseBytes(publicWireBody(responsesFromChat(chatAnswerOf(t, `{"role":"assistant","refusal":"I cannot help."}`))))
	assert.Equal(t, "I cannot help.", whole.Get("output.0.content.0.refusal").String(), whole.Raw)
}

func chatAnswerOf(t *testing.T, message string) *bfschemas.BifrostChatResponse {
	t.Helper()
	answer := &bfschemas.BifrostChatResponse{}
	require.NoError(t, json.Unmarshal([]byte(chatWhole(message, "stop")), answer))
	return answer
}

// @scenario "An answer that is cut off does not read as whole"
func TestResponsesChatStream_WithoutAFinishReasonEndsWithAnError(t *testing.T) {
	ch := make(chan *bfschemas.BifrostStreamChunk, 1)
	chunk := &bfschemas.BifrostChatResponse{}
	require.NoError(t, json.Unmarshal([]byte(deltaChunk(`{"content":"Once"}`, "null")), chunk))
	ch <- &bfschemas.BifrostStreamChunk{BifrostChatResponse: chunk}
	close(ch)
	it := newTranslatedResponsesIterator(ch, "m")
	for it.Next(context.Background()) {
		assert.NotEqual(t, "response.completed", gjson.GetBytes(it.Chunk(), "type").String())
	}
	var upstreamErr *domain.UpstreamError
	require.ErrorAs(t, it.Err(), &upstreamErr)
}

// @scenario "An answer that is cut off does not read as whole"
func TestResponsesStream_GeminiClosingHalfwayEndsWithAnError(t *testing.T) {
	for name, lane := range answerLanes(t) {
		if name != "Gemini" && name != "Vertex" {
			continue
		}
		upstream := newRecordedUpstream(t, http.StatusOK, sse(`{"candidates":[{"content":{"role":"model","parts":[{"text":"Once"}]}}],"usageMetadata":{"promptTokenCount":20,"totalTokenCount":25}}`))
		it, err := newLocalRouter(t).DispatchStream(context.Background(), lane.request("true"), lane.at(upstream.server.URL))
		require.NoError(t, err)
		for it.Next(context.Background()) {
			assert.NotEqual(t, "response.completed", gjson.GetBytes(it.Chunk(), "type").String(), name)
		}
		var upstreamErr *domain.UpstreamError
		require.ErrorAs(t, it.Err(), &upstreamErr, name)
		_ = it.Close()
	}
}

// @scenario "The first words of a Mistral answer are kept on a converted stream"
func TestMistral_ResponsesStreamKeepsTheFirstWords(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(chatStreamed("stop",
			`{"content":[{"type":"thinking","thinking":[{"type":"text","text":"Easy."}]}]}`,
			`{"content":[{"type":"text","text":"The sky "}]}`, `{"content":"is blue."}`)))
	}))
	t.Cleanup(upstream.Close)
	router := newLocalRouter(t)
	router.mistralBaseURL = upstream.URL

	it, err := router.DispatchStream(context.Background(), mistralResponsesRequest(`{"model":"m","input":"sky?","stream":true}`),
		domain.Credential{ID: "mp", ProviderID: domain.ProviderMistral, APIKey: "k"})
	require.NoError(t, err)
	t.Cleanup(func() { _ = it.Close() })
	events := readEvents(context.Background(), t, it)
	output := events[len(events)-1].Get("response.output").Array()
	require.Len(t, output, 2)
	assert.Equal(t, "Easy.", output[0].Get("content.0.text").String())
	assert.Equal(t, "The sky is blue.", output[1].Get("content.0.text").String())
}
