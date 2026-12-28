package providers

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type streamedItem struct {
	Type    string `json:"type"`
	Content []struct {
		Type      string `json:"type"`
		Text      string `json:"text"`
		Signature string `json:"signature"`
	} `json:"content"`
	Name string `json:"name"`
}

type streamedEvent struct {
	Type           string        `json:"type"`
	SequenceNumber int           `json:"sequence_number"`
	OutputIndex    *int          `json:"output_index"`
	ContentIndex   *int          `json:"content_index"`
	Item           *streamedItem `json:"item"`
	Text           string        `json:"text"`
	Response       *struct {
		ID     string         `json:"id"`
		Object string         `json:"object"`
		Output []streamedItem `json:"output"`
	} `json:"response"`
}

// streamConverted sends a conversion's events through the iterator and returns
// what the caller reads.
func streamConverted(t *testing.T, events ...string) []streamedEvent {
	t.Helper()
	ch := make(chan *bfschemas.BifrostStreamChunk, len(events))
	for _, raw := range events {
		event := &bfschemas.BifrostResponsesStreamResponse{}
		require.NoError(t, json.Unmarshal([]byte(raw), event), raw)
		ch <- &bfschemas.BifrostStreamChunk{BifrostResponsesStreamResponse: event}
	}
	close(ch)

	it := newTranslatedResponsesIterator(ch, "m")
	var got []streamedEvent
	for it.Next(context.Background()) {
		var event streamedEvent
		require.NoError(t, json.Unmarshal(it.Chunk(), &event), string(it.Chunk()))
		assert.Equal(t, len(got), event.SequenceNumber, "events are numbered in order")
		got = append(got, event)
	}
	require.NoError(t, it.Err())
	assert.Equal(t, 7, it.Usage().PromptTokens)
	return got
}

func kindsOf(events []streamedEvent) []string {
	kinds := make([]string, len(events))
	for i, event := range events {
		kinds[i] = event.Type
	}
	return kinds
}

const completedEvent = `{"type":"response.completed","response":{"id":"r1","output":null,"stop_reason":"stop","usage":{"input_tokens":7,"output_tokens":2,"total_tokens":9}}}`

// @scenario "A converted stream carries every event an OpenAI SDK reads"
func TestResponsesStream_AnnouncesTextThatArrivesAlone(t *testing.T) {
	got := streamConverted(
		t,
		`{"type":"response.output_text.delta","content_index":3,"delta":"{\"even\":"}`,
		`{"type":"response.output_text.delta","content_index":3,"delta":"true}"}`,
		completedEvent,
	)

	assert.Equal(t, []string{
		"response.created", "response.in_progress",
		"response.output_item.added", "response.content_part.added",
		"response.output_text.delta", "response.output_text.delta",
		"response.output_text.done", "response.content_part.done", "response.output_item.done",
		"response.completed",
	}, kindsOf(got))
	for _, event := range got[4:7] {
		assert.Equal(t, 0, *event.OutputIndex)
		assert.Equal(t, 0, *event.ContentIndex)
	}
	assert.JSONEq(t, `{"even":true}`, got[6].Text)

	final := got[9].Response
	assert.Equal(t, got[0].Response.ID, final.ID, "one id for the whole answer")
	assert.Equal(t, "response", final.Object)
	require.Len(t, final.Output, 1)
	assert.JSONEq(t, `{"even":true}`, final.Output[0].Content[0].Text)
}

// @scenario "A converted stream carries every event an OpenAI SDK reads"
func TestResponsesStream_NumbersPartsWithinTheirItemAndKeepsTheOutput(t *testing.T) {
	got := streamConverted(
		t,
		`{"type":"response.created","response":{"id":"r1"}}`,
		`{"type":"response.in_progress","response":{"id":"r1"}}`,
		`{"type":"response.output_item.added","output_index":1,"content_index":1,"item":{"id":"i1","type":"message","role":"assistant","content":[]}}`,
		`{"type":"response.content_part.added","output_index":1,"content_index":1,"part":{"type":"output_text","text":""}}`,
		`{"type":"response.output_text.delta","output_index":1,"content_index":1,"delta":"391"}`,
		`{"type":"response.output_item.done","output_index":1,"content_index":1,"item":{"id":"i1","type":"message","role":"assistant","content":[{"type":"output_text","text":"391"}]}}`,
		`{"type":"response.content_part.done","output_index":2,"content_index":2,"part":{"type":"output_text","text":""}}`,
		`{"type":"response.output_item.done","output_index":2,"content_index":2,"item":{"id":"i2","type":"function_call","name":"look","arguments":"{}"}}`,
		completedEvent,
	)

	assert.Equal(t, []string{
		"response.created", "response.in_progress",
		"response.output_item.added", "response.content_part.added",
		"response.output_text.delta", "response.output_item.done",
		"response.output_item.done", "response.completed",
	}, kindsOf(got), "the end of a part that never began is left out")
	assert.Equal(t, 0, *got[3].ContentIndex)
	assert.Equal(t, 0, *got[4].ContentIndex)
	final := got[7].Response
	require.Len(t, final.Output, 2)
	assert.Equal(t, "391", final.Output[0].Content[0].Text)
	assert.Equal(t, "look", final.Output[1].Name)
}

// guardrailEnd is a whole answer a Bedrock guardrail stopped before any token.
const guardrailEnd = `{"type":"response.completed","response":{"id":"r1","stop_reason":"guardrail_intervened","usage":{"input_tokens":0,"output_tokens":0,"total_tokens":0}}}`

// madeUpEnd is the final event bifrost writes itself when Bedrock's stream
// closes halfway: a stop reason nothing gave, and no usage.
const madeUpEnd = `{"type":"response.completed","response":{"id":"r1","stop_reason":"stop","usage":{"input_tokens":0,"output_tokens":0,"total_tokens":0}}}`

// @scenario "An answer that is cut off does not read as whole"
func TestResponsesStream_BedrockClosingHalfwayEndsWithAnError(t *testing.T) {
	for end, whole := range map[string]bool{madeUpEnd: false, completedEvent: true, guardrailEnd: true} {
		ch := make(chan *bfschemas.BifrostStreamChunk, 2)
		for _, raw := range []string{`{"type":"response.output_text.delta","delta":"Once"}`, end} {
			event := &bfschemas.BifrostResponsesStreamResponse{}
			require.NoError(t, json.Unmarshal([]byte(raw), event))
			ch <- &bfschemas.BifrostStreamChunk{BifrostResponsesStreamResponse: event}
		}
		close(ch)
		it := newTranslatedResponsesIterator(ch, "m")
		it.wantsUsage = true
		last := ""
		for it.Next(context.Background()) {
			last = string(it.Chunk())
		}
		assert.Equal(t, whole, it.Err() == nil)
		assert.Equal(t, whole, strings.Contains(last, "response.completed") || strings.Contains(last, "response.incomplete"), last)
	}
}

// @scenario "Streamed reasoning can be sent back in the next turn"
func TestResponsesStream_ReasoningKeepsItsTextAndSignature(t *testing.T) {
	got := streamConverted(
		t,
		`{"type":"response.created","response":{"id":"r1"}}`,
		`{"type":"response.output_item.added","output_index":0,"item":{"id":"i0","type":"reasoning","summary":[]}}`,
		`{"type":"response.reasoning_summary_text.delta","output_index":0,"delta":"17 * 23 "}`,
		`{"type":"response.reasoning_summary_text.delta","output_index":0,"delta":"= 391"}`,
		`{"type":"response.reasoning_summary_text.delta","output_index":0,"signature":"sig-1"}`,
		`{"type":"response.reasoning_summary_text.done","output_index":0,"text":""}`,
		`{"type":"response.output_item.done","output_index":0,"item":{"id":"i0","type":"reasoning","summary":[]}}`,
		completedEvent,
	)

	assert.Equal(t, "17 * 23 = 391", got[5].Text)
	for _, item := range []streamedItem{*got[6].Item, got[7].Response.Output[0]} {
		require.Len(t, item.Content, 1)
		assert.Equal(t, "reasoning_text", item.Content[0].Type)
		assert.Equal(t, "17 * 23 = 391", item.Content[0].Text)
		assert.Equal(t, "sig-1", item.Content[0].Signature)
	}
}
