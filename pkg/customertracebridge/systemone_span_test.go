package customertracebridge

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/propagation"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"

	"github.com/langwatch/langwatch/pkg/aitrace"
)

// A System One call reads text that may hold a person's address or name, so
// its span states what the call cost and never what it read or answered.

// @scenario "A System One span carries usage and cost but no state, questions or answers"
func TestEmitter_SystemOneSpan_CarriesUsageAndCostButNoContent(t *testing.T) {
	const state = "PRIVATE-STATE-TEXT"
	const answer = "PRIVATE-ANSWER-NAME"
	sr := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(sr))
	e := &Emitter{tp: tp, tracer: tp.Tracer("test"), propagator: propagation.TraceContext{}}

	params := aitrace.Params{
		ProviderID:  aitrace.ProviderTypeSafe,
		Model:       "jev-1.14.0",
		RequestType: aitrace.RequestTypeSystemOne,
		RequestBody: []byte(`{"model":"jev-1.14.0","state":"` + state + `","messages":[{"role":"user","content":"` + state + `"}],` +
			`"questions":{"q":{"type":"category","instructions":"` + state + `"}}}`),
		ResponseBody: []byte(`{"answers":{"` + answer + `":{"probabilities":{"allow":0.9}}},` +
			`"usage":{"input_tokens":321,"output_tokens":0}}`),
		Usage: aitrace.Usage{PromptTokens: 321, TotalTokens: 321, CostMicroUSD: 13},
	}
	ctx, _ := e.BeginSpan(context.Background(), "proj-test", params.RequestType)
	e.EndSpan(ctx, params)

	spans := sr.Ended()
	require.Len(t, spans, 1)
	span := spans[0]

	in, ok := findIntAttr(span, "gen_ai.usage.input_tokens")
	require.True(t, ok)
	assert.EqualValues(t, 321, in)
	cost, ok := findIntAttr(span, string(attrCost))
	require.True(t, ok)
	assert.EqualValues(t, 13, cost)

	for _, kv := range span.Attributes() {
		value := kv.Value.String()
		assert.NotContains(t, value, state, "attribute %s carries the state", kv.Key)
		assert.NotContains(t, value, answer, "attribute %s carries the answers", kv.Key)
		assert.False(t, strings.HasPrefix(string(kv.Key), "gen_ai.input.messages"), "no input messages on a System One span")
		assert.False(t, strings.HasPrefix(string(kv.Key), "gen_ai.output.messages"), "no output messages on a System One span")
	}
}
