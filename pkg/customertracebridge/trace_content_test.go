package customertracebridge

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"

	"github.com/langwatch/langwatch/pkg/aitrace"
)

// A key whose trace content is structural keeps its span and loses only the
// two message attributes (specs/ai-gateway/trace-content.feature).

func endOneSpan(t *testing.T, params aitrace.Params) sdktrace.ReadOnlySpan {
	t.Helper()
	sr := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(sr))
	e := &Emitter{tp: tp, tracer: tp.Tracer("test"), propagator: propagation.TraceContext{}}
	ctx, _ := e.BeginSpan(context.Background(), "proj-test", params.RequestType)
	e.EndSpan(ctx, params)
	spans := sr.Ended()
	require.Len(t, spans, 1)
	return spans[0]
}

func hasAttr(span sdktrace.ReadOnlySpan, key attribute.Key) bool {
	for _, kv := range span.Attributes() {
		if kv.Key == key {
			return true
		}
	}
	return false
}

// @scenario "A mint warns of the sessions a blocking budget has no usage for"
func TestEndSpan_StampsTheUnreportedSessionsOfAKey(t *testing.T) {
	warned := attribute.NewSet(endSpanAttributes(context.Background(), aitrace.Params{
		UnreportedSessions: 20,
	})...)
	count, _ := warned.Value(AttrUnreportedSessions)
	assert.Equal(t, int64(20), count.AsInt64())

	quiet := attribute.NewSet(endSpanAttributes(context.Background(), aitrace.Params{})...)
	assert.False(t, quiet.HasValue(AttrUnreportedSessions))
}

// @scenario "The session's span records that guardrails were not applied"
func TestEndSpan_StampsGuardrailsNotApplied(t *testing.T) {
	skipped := attribute.NewSet(endSpanAttributes(context.Background(), aitrace.Params{
		GuardrailsNotApplied: "realtime_session",
	})...)
	reason, _ := skipped.Value(AttrGuardrailsNotApplied)
	assert.Equal(t, "realtime_session", reason.AsString())

	plain := attribute.NewSet(endSpanAttributes(context.Background(), aitrace.Params{})...)
	assert.False(t, plain.HasValue(AttrGuardrailsNotApplied))
}

// @scenario "A structural key's span carries no message bodies"
func TestEndSpan_StructuralTraceContentDropsMessageBodies(t *testing.T) {
	t.Run("when the call answered", func(t *testing.T) {
		p := baseParams()
		p.Usage.CostMicroUSD = 7
		p.TraceContent = aitrace.TraceContentStructural
		span := endOneSpan(t, p)

		assert.False(t, hasAttr(span, attrInputMessages), "no input messages")
		assert.False(t, hasAttr(span, attrOutputMessages), "no output messages")
		in, ok := findIntAttr(span, "gen_ai.usage.input_tokens")
		require.True(t, ok)
		assert.EqualValues(t, 10, in)
		cost, ok := findIntAttr(span, string(attrCost))
		require.True(t, ok)
		assert.EqualValues(t, 7, cost)
		for _, kv := range span.Attributes() {
			assert.NotContains(t, kv.Value.String(), mirrorTestCompletion, "attribute %s carries the answer", kv.Key)
		}
	})

	t.Run("when the answer reports no output tokens", func(t *testing.T) {
		p := baseParams()
		p.Usage = aitrace.Usage{PromptTokens: 10, TotalTokens: 10}
		p.TraceContent = aitrace.TraceContentStructural
		span := endOneSpan(t, p)

		assert.False(t, hasAttr(span, attrDrop), "an answered call is not an empty probe because its body was left out")
	})
}

// @scenario "A key with content trace content keeps its message bodies"
func TestEndSpan_ContentTraceContentKeepsMessageBodies(t *testing.T) {
	for name, content := range map[string]string{"unset": "", "content": aitrace.TraceContentFull} {
		t.Run(name, func(t *testing.T) {
			p := baseParams()
			p.TraceContent = content
			span := endOneSpan(t, p)

			assert.True(t, hasAttr(span, attrInputMessages))
			assert.True(t, hasAttr(span, attrOutputMessages))
		})
	}
}
