package esimport

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var startedAt = time.Date(2023, 5, 4, 10, 0, 0, 0, time.UTC)

func convertText(t *testing.T, document string, plain bool) object {
	t.Helper()
	decoded, err := decodeJSON([]byte(document))
	require.NoError(t, err)
	trace, err := convert(objectOf(decoded), plain)
	require.NoError(t, err)
	encoded, err := json.Marshal(trace.body)
	require.NoError(t, err)
	var out object
	require.NoError(t, json.Unmarshal(encoded, &out))
	return out
}

func TestConvertVersion2(t *testing.T) {
	trace := convertText(t, documentV2("trace-1", startedAt), false)
	at := float64(startedAt.UnixMilli())

	assert.Equal(t, "It ships today.", trace["expected_output"])
	assert.Equal(t, object{
		"thread_id": "thread-1", "user_id": "user-1", "customer_id": "customer-1", "labels": []any{"beta", "web"},
		"sdk_language": "python", "region": "north", "cart": `{"total":{"amount":{"eur":3}}}`, "tags": []any{"a", "b"},
	}, trace["metadata"])
	assert.Equal(t, []any{object{
		"span_id": "span-rag", "trace_id": "trace-1", "type": "rag", "name": "search",
		"input":      object{"type": "text", "value": "order"},
		"output":     object{"type": "json", "value": object{"hits": 2.0}},
		"contexts":   []any{object{"document_id": "doc-1", "chunk_id": "0", "content": "Orders ship daily."}},
		"error":      object{"has_error": true, "message": "slow", "stacktrace": []any{"line 1"}},
		"params":     object{"temperature": 0.2},
		"metrics":    object{"prompt_tokens": 12.0, "cost": 0.0021, "tokens_estimated": true},
		"timestamps": object{"started_at": at, "first_token_at": at + 200, "finished_at": at + 1200},
	}}, trace["spans"])
	assert.Equal(t, []any{object{
		"evaluation_id": "eval_own", "evaluator_id": "evaluator_1", "type": "ragas/faithfulness", "name": "Faithfulness",
		"status": "processed", "score": 0.9, "passed": true, "inputs": object{"output": "On its way."},
		"timestamps": object{"started_at": at + 60000, "finished_at": at + 61000},
	}}, trace["evaluations"])
	assert.Equal(t, []any{object{
		"event_id": "event-1", "event_type": "thumbs_up_down", "metrics": object{"vote": 1.0},
		"event_details": object{"feedback": "thanks"}, "timestamp": at + 90000,
	}}, trace["events"])
}

func TestConvertVersion1(t *testing.T) {
	trace := convertText(t, documentV1("trace-1", startedAt), false)
	other := convertText(t, documentV1("trace-2", startedAt), false)
	at := float64(startedAt.UnixMilli())

	assert.Equal(t, object{"user_id": "42", "labels": []any{"beta"}, "region": "north"}, trace["metadata"])
	span := objectOf(listOf(trace["spans"])[0])
	assert.Equal(t, "span-1", span["span_id"])
	assert.Equal(t, object{"started_at": at, "finished_at": at + 1000}, span["timestamps"])
	assert.Equal(t, "gpt-6-luna", span["model"])

	evaluations := listOf(trace["evaluations"])
	require.Len(t, evaluations, 1, "the evaluation that never finished stays behind")
	evaluation := objectOf(evaluations[0])
	assert.Equal(t, "check_tone", evaluation["evaluator_id"])
	assert.Equal(t, "ragas/tone", evaluation["type"])
	assert.Equal(t, object{"finished_at": at + 60000}, evaluation["timestamps"])
	assert.NotEqual(t, "check_tone", evaluation["evaluation_id"])
	assert.NotEqual(t, objectOf(listOf(other["evaluations"])[0])["evaluation_id"], evaluation["evaluation_id"],
		"an id shared by every trace would leave one evaluation in the whole project")

	event := objectOf(listOf(trace["events"])[0])
	assert.Equal(t, object{"vote": -1.0}, event["metrics"])
	assert.Equal(t, object{"feedback": "wrong order"}, event["event_details"])
	assert.InDelta(t, at, event["timestamp"], 0)
	assert.Equal(t, event["event_id"], objectOf(listOf(convertText(t, documentV1("trace-1", startedAt), false)["events"])[0])["event_id"])
}

func TestConvertValues(t *testing.T) {
	cases := map[string]struct {
		raw   string
		plain bool
		want  any
	}{
		"chat messages":              {`{"type":"chat_messages","value":"[{\"role\":\"user\"}]"}`, false, object{"type": "chat_messages", "value": []any{object{"role": "user"}}}},
		"chat messages, second try":  {`{"type":"chat_messages","value":"[{\"role\":\"user\"}]"}`, true, object{"type": "json", "value": []any{object{"role": "user"}}}},
		"text that is not JSON":      {`{"type":"text","value":"[1] see note"}`, false, object{"type": "raw", "value": "[1] see note"}},
		"text holding an object":     {`{"type":"text","value":"{\"a\":true}"}`, false, object{"type": "json", "value": object{"a": true}}},
		"a list of typed values":     {`{"type":"list","value":"[{\"type\":\"text\",\"value\":\"a\"}]"}`, false, object{"type": "list", "value": []any{object{"type": "text", "value": "a"}}}},
		"a guardrail's own verdict":  {`{"type":"guardrail_result","value":"{\"passed\":true}"}`, false, object{"type": "guardrail_result", "value": object{"passed": true}}},
		"a type from another writer": {`{"type":"html","value":"\"<b>\""}`, false, object{"type": "json", "value": "<b>"}},
		"nothing":                    {`{"type":"text"}`, false, nil},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			decoded, err := decodeJSON([]byte(c.raw))
			require.NoError(t, err)
			assert.Equal(t, c.want, traceReader{plain: c.plain}.value(decoded))
		})
	}
}

func TestConvertKeepsATraceWithoutSpans(t *testing.T) {
	trace := convertText(t, `{"trace_id":"trace-1","timestamps":{"started_at":1683194400000},"input":{"value":"hi"},"metrics":{"total_time_ms":500,"total_cost":0.1}}`, false)

	span := objectOf(listOf(trace["spans"])[0])
	assert.Equal(t, object{"type": "raw", "value": "hi"}, span["input"])
	assert.Equal(t, object{"started_at": 1683194400000.0, "finished_at": 1683194400500.0}, span["timestamps"])
	assert.Equal(t, object{"cost": 0.1}, span["metrics"])
}

func TestConvertNamesWhatIsMissing(t *testing.T) {
	for document, want := range map[string]string{
		`{"timestamps":{"started_at":1683194400000}}`:                                         "the document has no trace_id",
		`{"trace_id":"trace-1","spans":[{"span_id":"a"}]}`:                                    "the trace has no start time",
		`{"trace_id":"trace-1","timestamps":{"started_at":1683194400000},"evaluations":[{}]}`: errNoSpans.Error(),
	} {
		decoded, err := decodeJSON([]byte(document))
		require.NoError(t, err)
		_, err = convert(objectOf(decoded), false)
		require.EqualError(t, err, want)
	}
}

// @scenario "Equal evaluations of different traces stay apart"
func TestConvertKeepsEqualEvaluationsOfTwoTracesApart(t *testing.T) {
	idOf := func(traceID string) string {
		trace := convertText(t, `{"trace_id":"`+traceID+`","timestamps":{"started_at":1683194400000},"spans":[{"span_id":"a"}],
			"evaluations":[{"evaluation_id":"eval_md5_0cc175b9","evaluator_id":"customeval_tone","name":"tone","status":"processed","passed":true}]}`, false)
		return textOf(objectOf(listOf(trace["evaluations"])[0])["evaluation_id"])
	}

	first, second := idOf("trace-1"), idOf("trace-1")
	assert.Equal(t, first, second, "a second run names it the same")
	assert.NotEqual(t, first, idOf("trace-2"), "the project keeps one evaluation per id")
}

// @scenario "The text of a trace without spans stays as it was"
func TestConvertKeepsTheTextOfATraceWithoutSpans(t *testing.T) {
	trace := convertText(t, `{"trace_id":"trace-1","timestamps":{"started_at":1683194400000},"input":{"value":"null"},"output":{"value":"\"yes\""}}`, false)

	span := objectOf(listOf(trace["spans"])[0])
	assert.Equal(t, object{"type": "raw", "value": "null"}, span["input"])
	assert.Equal(t, object{"type": "raw", "value": `"yes"`}, span["output"])
}
