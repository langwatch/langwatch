package pipeline

// Which trace a spend record names. The record opens before the trace does, so
// the admission can only name the caller's own trace, and the outcome names the
// one the request landed in.

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace"

	"github.com/langwatch/langwatch/pkg/customertracebridge"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const (
	customerTrace       = "0af7651916cd43dd8448eb211c80319c"
	customerTraceparent = "00-" + customerTrace + "-b7ad6b7169203331-01"
	callerTrace         = "4bf92f3577b34da6a3ce929d0e0e4736"
	callerTraceparent   = "00-" + callerTrace + "-00f067aa0ba902b7-01"
)

// spendThenTrace is the order the app builds: Spend outermost, Trace innermost.
// It counts the customer spans it opens.
func spendThenTrace(rec *recordingEmitter, opened *int) (Interceptor, Interceptor) {
	begin := func(ctx context.Context, _ string, _ domain.RequestType) (context.Context, string) {
		*opened++
		return ctx, customerTraceparent
	}
	return Spend(rec), Trace(begin, func(context.Context, domain.AITraceParams) {})
}

// gatewayContext carries the gateway's own span, whose trace no project can open.
func gatewayContext() context.Context {
	return trace.ContextWithSpanContext(context.Background(), trace.NewSpanContext(trace.SpanContextConfig{
		TraceID: trace.TraceID{1}, SpanID: trace.SpanID{1}, TraceFlags: trace.FlagsSampled,
	}))
}

func answer(context.Context, *Call) (*domain.Response, error) {
	return &domain.Response{Usage: domain.Usage{PromptTokens: 10, CompletionTokens: 3}}, nil
}

// @scenario "A spend record names the trace the request landed in"
func TestSpendOutcomeNamesTheCustomerTrace(t *testing.T) {
	for name, next := range map[string]DispatchFunc{
		"answered": answer,
		"failed at the provider": func(context.Context, *Call) (*domain.Response, error) {
			return nil, errors.New("provider exploded")
		},
	} {
		t.Run(name, func(t *testing.T) {
			rec, opened := &recordingEmitter{}, 0
			spend, traces := spendThenTrace(rec, &opened)

			_, _ = spend.Sync(traces.Sync(next))(gatewayContext(), spendTestCall())

			require.Len(t, rec.admitted, 1)
			assert.Empty(t, rec.admitted[0].TraceID, "its trace is not open yet, and the gateway's own is not it")
			outcomes := slices.Concat(rec.confirms, rec.fails)
			require.Len(t, outcomes, 1)
			assert.Equal(t, customerTrace, outcomes[0].Attribution.TraceID)
		})
	}
}

// @scenario "A spend record names the trace the request landed in"
func TestSpendStreamOutcomeNamesTheCustomerTrace(t *testing.T) {
	rec, opened := &recordingEmitter{}, 0
	spend, traces := spendThenTrace(rec, &opened)
	next := func(context.Context, *Call) (domain.StreamIterator, error) {
		return &stubIterator{usage: domain.Usage{PromptTokens: 4}}, nil
	}

	stream, err := spend.Stream(traces.Stream(next))(gatewayContext(), spendTestCall())
	require.NoError(t, err)
	require.NoError(t, stream.Close())

	require.Len(t, rec.confirms, 1)
	assert.Equal(t, customerTrace, rec.confirms[0].Attribution.TraceID)
}

// @scenario "A refused request names no trace and is recorded as before"
func TestSpendOfARefusedRequestNamesNoTrace(t *testing.T) {
	for name, call := range map[string]func() *Call{"chat": spendTestCall, "session mint": realtimeMintCall} {
		t.Run(name, func(t *testing.T) {
			rec, opened := &recordingEmitter{}, 0
			spend, traces := spendThenTrace(rec, &opened)
			budget := PreOnly("budget", func(ctx context.Context, _ *Call) error {
				return herr.New(ctx, domain.ErrBudgetExceeded, nil)
			})

			_, err := spend.Sync(budget.Sync(traces.Sync(answer)))(gatewayContext(), call())
			require.Error(t, err)

			assert.Zero(t, opened, "a refusal writes no trace")
			require.Len(t, rec.admitted, 1)
			require.Len(t, rec.fails, 1)
			assert.Empty(t, rec.confirms)
			assert.Empty(t, rec.admitted[0].TraceID)
			assert.Empty(t, rec.fails[0].Attribution.TraceID)
			assert.Equal(t, "budget_exceeded", rec.fails[0].Err.Type)
			assert.Equal(t, domain.Usage{}, rec.fails[0].Usage, "a refused request used and costs nothing")
			assert.Equal(t, rec.admitted[0].OccurredAt, rec.fails[0].Attribution.AdmittedAt)
		})
	}
}

// @scenario "A session mint's open record names the trace it was minted in"
func TestSpendAdmissionOfASessionMintNamesTheCustomerTrace(t *testing.T) {
	rec, opened := &recordingEmitter{}, 0
	spend, traces := spendThenTrace(rec, &opened)

	_, err := spend.Sync(traces.Sync(answer))(gatewayContext(), realtimeMintCall())
	require.NoError(t, err)

	require.Len(t, rec.admitted, 1)
	assert.Equal(t, customerTrace, rec.admitted[0].TraceID)
	assert.Empty(t, slices.Concat(rec.confirms, rec.fails), "the session is settled by its usage reports")
}

// @scenario "A spend record names the trace the request landed in"
func TestSpendAdmissionNamesNoTraceTheRequestCannotLandIn(t *testing.T) {
	for name, traceparent := range map[string]string{
		"zero span id":  "00-" + callerTrace + "-0000000000000000-01",
		"zero trace id": "00-00000000000000000000000000000000-00f067aa0ba902b7-01",
		"not one":       "hello",
	} {
		t.Run(name, func(t *testing.T) {
			rec, opened := &recordingEmitter{}, 0
			spend, traces := spendThenTrace(rec, &opened)
			ctx := customertracebridge.WithTraceParent(gatewayContext(), traceparent)

			_, err := spend.Sync(traces.Sync(answer))(ctx, spendTestCall())
			require.NoError(t, err)

			require.Len(t, rec.admitted, 1)
			assert.Empty(t, rec.admitted[0].TraceID)
			assert.Equal(t, customerTrace, rec.confirms[0].Attribution.TraceID)
		})
	}
}

// @scenario "A caller's own trace is named from the admission on"
func TestSpendAdmissionNamesTheCallersTrace(t *testing.T) {
	rec := &recordingEmitter{}
	ctx := customertracebridge.WithTraceParent(gatewayContext(), callerTraceparent)

	_, err := Spend(rec).Sync(answer)(ctx, spendTestCall())
	require.NoError(t, err)

	require.Len(t, rec.admitted, 1)
	assert.Equal(t, callerTrace, rec.admitted[0].TraceID)
	require.Len(t, rec.confirms, 1)
	assert.Equal(t, callerTrace, rec.confirms[0].Attribution.TraceID)
}
