package langwatch

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/attribute"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

func TestSetGenAIMessages(t *testing.T) {
	t.Run("input/output messages are emitted in the gen_ai format", func(t *testing.T) {
		attrs := recordSpan(t, func(s *Span) {
			s.SetGenAIInputMessages([]ChatMessage{TextMessage(ChatRoleUser, "hello")}).
				SetGenAIOutputMessages([]ChatMessage{TextMessage(ChatRoleAssistant, "hi there")}).
				SetGenAISystemInstructions("be terse")
		})

		var in []map[string]any
		require.NoError(t, json.Unmarshal([]byte(attrs["gen_ai.input.messages"].AsString()), &in))
		require.Len(t, in, 1)
		assert.Equal(t, "user", in[0]["role"])
		assert.Equal(t, "hello", in[0]["content"])

		var out []map[string]any
		require.NoError(t, json.Unmarshal([]byte(attrs["gen_ai.output.messages"].AsString()), &out))
		assert.Equal(t, "assistant", out[0]["role"])

		assert.Equal(t, "be terse", attrs["gen_ai.system_instructions"].AsString())
		// gen_ai-native: SetGenAI* does NOT also write the langwatch.input envelope.
		_, lw := attrs[AttributeLangWatchInput]
		assert.False(t, lw, "SetGenAIInputMessages is gen_ai-native, not langwatch.input")
	})
}

func TestSetTraceName(t *testing.T) {
	t.Run("it records langwatch.trace.name", func(t *testing.T) {
		attrs := recordSpan(t, func(s *Span) { s.SetTraceName("Checkout flow") })
		assert.Equal(t, "Checkout flow", attrs[AttributeLangWatchTraceName].AsString())
	})
}

func TestSDKAttributes(t *testing.T) {
	t.Run("every span the tracer starts carries the SDK identity for analytics", func(t *testing.T) {
		attrs := recordSpan(t, func(s *Span) {})
		assert.Equal(t, "langwatch-sdk-go", attrs[AttributeLangWatchSDKName].AsString())
		assert.Equal(t, "go", attrs[AttributeLangWatchSDKLanguage].AsString())
		assert.Equal(t, Version, attrs[AttributeLangWatchSDKVersion].AsString())
	})
}

func evaluationEventAttrs(t *testing.T, ev sdktrace.Event) map[string]attribute.Value {
	t.Helper()
	got := make(map[string]attribute.Value, len(ev.Attributes))
	for _, kv := range ev.Attributes {
		got[string(kv.Key)] = kv.Value
	}
	return got
}

func TestRecordEvaluation(t *testing.T) {
	// @scenario "The Go SDK sends RecordEvaluation as a gen_ai.evaluation.result span event"
	t.Run("it adds a gen_ai.evaluation.result event with the extension attributes", func(t *testing.T) {
		stub := recordSpanStub(t, func(s *Span) {
			s.RecordEvaluation(Evaluation{
				Name:    "answer relevancy",
				Passed:  Bool(true),
				Score:   Float64(0.92),
				Label:   "relevant",
				Details: "it answers the question",
			})
		})

		require.Len(t, stub.Events, 1)
		ev := stub.Events[0]
		assert.Equal(t, "gen_ai.evaluation.result", ev.Name)

		got := evaluationEventAttrs(t, ev)
		assert.Equal(t, "answer relevancy", got["gen_ai.evaluation.name"].AsString())
		assert.InDelta(t, 0.92, got["gen_ai.evaluation.score.value"].AsFloat64(), 1e-9)
		assert.Equal(t, "relevant", got["gen_ai.evaluation.score.label"].AsString())
		assert.Equal(t, "it answers the question", got["gen_ai.evaluation.explanation"].AsString())
		assert.Equal(t, "processed", got["langwatch.evaluation.status"].AsString(), "status defaults to processed")
		assert.True(t, got["langwatch.evaluation.passed"].AsBool())
		assert.NotContains(t, got, "langwatch.evaluation.id", "an unset id is left off the event")
		assert.NotContains(t, got, "error.type")
	})

	// @scenario "The Go SDK sends a cost and an error on the event"
	t.Run("it sends a cost and an error", func(t *testing.T) {
		finishedAt := int64(1_700_000_000_123)
		stub := recordSpanStub(t, func(s *Span) {
			s.RecordEvaluation(Evaluation{
				EvaluationID: "eval_given",
				Name:         "judge",
				Status:       EvaluationStatusError,
				Cost:         &Money{Currency: "USD", Amount: 0.002},
				Error:        &EvaluationError{HasError: true, Message: "judge timed out", Stacktrace: []string{"a", "b"}},
				Timestamps:   &EvaluationTimestamps{FinishedAt: &finishedAt},
			})
		})

		require.Len(t, stub.Events, 1)
		ev := stub.Events[0]
		got := evaluationEventAttrs(t, ev)
		assert.Equal(t, "eval_given", got["langwatch.evaluation.id"].AsString())
		assert.Equal(t, "error", got["langwatch.evaluation.status"].AsString())
		assert.InDelta(t, 0.002, got["langwatch.evaluation.cost.amount"].AsFloat64(), 1e-12)
		assert.Equal(t, "USD", got["langwatch.evaluation.cost.currency"].AsString())
		assert.Equal(t, "_OTHER", got["error.type"].AsString())
		assert.Equal(t, "judge timed out", got["exception.message"].AsString())
		assert.Equal(t, "a\nb", got["exception.stacktrace"].AsString())
		assert.Equal(t, finishedAt, ev.Time.UnixMilli(), "the event is timed at FinishedAt")
	})
}

func TestRecordEvent(t *testing.T) {
	t.Run("thumbs up records a thumbs_up_down event with vote +1 and feedback", func(t *testing.T) {
		stub := recordSpanStub(t, func(s *Span) { s.RecordThumbsUp("great answer") })
		require.Len(t, stub.Events, 1)
		ev := stub.Events[0]
		assert.Equal(t, "langwatch.event", ev.Name)

		got := map[string]string{}
		var vote float64
		for _, kv := range ev.Attributes {
			if string(kv.Key) == "event.metrics.vote" {
				vote = kv.Value.AsFloat64()
				continue
			}
			got[string(kv.Key)] = kv.Value.AsString()
		}
		assert.Equal(t, "thumbs_up_down", got["event.type"])
		assert.EqualValues(t, 1, vote)
		assert.Equal(t, "great answer", got["event.details.feedback"])
	})

	t.Run("an event with no type is dropped rather than recorded unclassifiable", func(t *testing.T) {
		stub := recordSpanStub(t, func(s *Span) {
			s.RecordEvent(Event{Metrics: map[string]float64{"vote": 1}})
		})
		assert.Empty(t, stub.Events, "the server classifies by event.type, so an empty Type is unusable")
	})

	t.Run("thumbs down records vote -1 with no feedback detail", func(t *testing.T) {
		stub := recordSpanStub(t, func(s *Span) { s.RecordThumbsDown() })
		ev := stub.Events[0]
		var vote float64
		hasFeedback := false
		for _, kv := range ev.Attributes {
			switch string(kv.Key) {
			case "event.metrics.vote":
				vote = kv.Value.AsFloat64()
			case "event.details.feedback":
				hasFeedback = true
			}
		}
		assert.EqualValues(t, -1, vote)
		assert.False(t, hasFeedback)
	})
}
