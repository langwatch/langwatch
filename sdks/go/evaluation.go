package langwatch

import (
	"strings"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"

	semconv "go.opentelemetry.io/otel/semconv/v1.41.0"
)

// EvaluationError captures a failed evaluation, matching the server's error shape.
type EvaluationError struct {
	HasError   bool     `json:"has_error"`
	Message    string   `json:"message"`
	Stacktrace []string `json:"stacktrace,omitempty"`
}

// EvaluationTimestamps records when an evaluation ran, in unix epoch milliseconds.
type EvaluationTimestamps struct {
	StartedAt  *int64 `json:"started_at,omitempty"`
	FinishedAt *int64 `json:"finished_at,omitempty"`
}

// Evaluation is the result of an evaluation or guardrail attached to a span via
// RecordEvaluation. Only Name is required; Status defaults to "processed". The
// field shape matches the LangWatch REST evaluation schema, so the same value
// can also be submitted by trace id through the client SDK.
type Evaluation struct {
	EvaluationID string                `json:"evaluation_id,omitempty"`
	Name         string                `json:"name"`
	Type         string                `json:"type,omitempty"`
	IsGuardrail  *bool                 `json:"is_guardrail,omitempty"`
	Status       EvaluationStatus      `json:"status,omitempty"`
	Passed       *bool                 `json:"passed,omitempty"`
	Score        *float64              `json:"score,omitempty"`
	Label        string                `json:"label,omitempty"`
	Details      string                `json:"details,omitempty"`
	Cost         *Money                `json:"cost,omitempty"`
	Error        *EvaluationError      `json:"error,omitempty"`
	Timestamps   *EvaluationTimestamps `json:"timestamps,omitempty"`
}

// unclassifiedErrorType is the error.type the semantic conventions name for an
// error with no class of its own.
const unclassifiedErrorType = "_OTHER"

// RecordEvaluation attaches an evaluation result to the span as OpenTelemetry's
// gen_ai.evaluation.result span event, with LangWatch's langwatch.evaluation.*
// attributes for what the convention lacks (pass/fail, status, cost, ids). Status
// defaults to "processed"; the event is timed at Timestamps.FinishedAt when set.
//
//	span.RecordEvaluation(langwatch.Evaluation{
//	    Name:   "answer relevancy",
//	    Passed: langwatch.Bool(true),
//	    Score:  langwatch.Float64(0.92),
//	})
func (s *Span) RecordEvaluation(eval Evaluation) *Span {
	if eval.Status == "" {
		eval.Status = EvaluationStatusProcessed
	}
	options := []trace.EventOption{trace.WithAttributes(evaluationAttributes(eval)...)}
	if eval.Timestamps != nil && eval.Timestamps.FinishedAt != nil {
		options = append(options, trace.WithTimestamp(time.UnixMilli(*eval.Timestamps.FinishedAt)))
	}
	s.AddEvent(EventGenAIEvaluationResult, options...)
	return s
}

// evaluationAttributes returns the event's attributes: the convention's, then
// LangWatch's extension. Fields left unset are left off the event.
func evaluationAttributes(eval Evaluation) []attribute.KeyValue {
	attrs := []attribute.KeyValue{
		semconv.GenAIEvaluationNameKey.String(eval.Name),
		AttributeLangWatchEvaluationStatus.String(string(eval.Status)),
	}
	if eval.Score != nil {
		attrs = append(attrs, semconv.GenAIEvaluationScoreValueKey.Float64(*eval.Score))
	}
	if eval.Label != "" {
		attrs = append(attrs, semconv.GenAIEvaluationScoreLabelKey.String(eval.Label))
	}
	if eval.Details != "" {
		attrs = append(attrs, semconv.GenAIEvaluationExplanationKey.String(eval.Details))
	}
	if eval.EvaluationID != "" {
		attrs = append(attrs, AttributeLangWatchEvaluationID.String(eval.EvaluationID))
	}
	if eval.Type != "" {
		attrs = append(attrs, AttributeLangWatchEvaluationType.String(eval.Type))
	}
	if eval.Passed != nil {
		attrs = append(attrs, AttributeLangWatchEvaluationPassed.Bool(*eval.Passed))
	}
	if eval.IsGuardrail != nil {
		attrs = append(attrs, AttributeLangWatchEvaluationIsGuardrail.Bool(*eval.IsGuardrail))
	}
	if eval.Cost != nil {
		attrs = append(attrs,
			AttributeLangWatchEvaluationCostAmount.Float64(eval.Cost.Amount),
			AttributeLangWatchEvaluationCostCurrency.String(eval.Cost.Currency),
		)
	}
	if eval.Error != nil {
		attrs = append(attrs,
			semconv.ErrorTypeKey.String(unclassifiedErrorType),
			semconv.ExceptionMessageKey.String(eval.Error.Message),
		)
		if len(eval.Error.Stacktrace) > 0 {
			attrs = append(attrs, semconv.ExceptionStacktraceKey.String(strings.Join(eval.Error.Stacktrace, "\n")))
		}
	}
	return attrs
}
