package gatewaymetrics

import (
	"context"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Directions a guardrail can be evaluated in.
const (
	DirectionRequest     = "request"
	DirectionResponse    = "response"
	DirectionStreamChunk = "stream_chunk"
)

// guardrailEvaluator is redeclared here, rather than imported from the app
// layer, so this adapter stays free of an app dependency. It mirrors
// app.GuardrailEvaluator.
type guardrailEvaluator interface {
	EvaluatePre(ctx context.Context, bundle *domain.Bundle, req *domain.Request) (domain.GuardrailVerdict, error)
	EvaluatePost(ctx context.Context, bundle *domain.Bundle, req *domain.Request, resp *domain.Response) (domain.GuardrailVerdict, error)
	EvaluateChunk(ctx context.Context, bundle *domain.Bundle, req *domain.Request, chunk []byte) (domain.GuardrailVerdict, error)
}

// GuardrailCounter decorates a guardrail evaluator with verdict counting,
// following the same wrap-the-port pattern as gatewaytracer's stamping
// emitter. The counting sits outside the evaluator so the decision logic
// stays untouched.
//
// An evaluation the gateway could not complete is counted by what happened to
// the traffic: fail_open when it passed unchecked, which an operator has to be
// able to tell from an allow, and block when the key fails closed and the call
// was refused.
//
// The request and response directions surface the failure as an error. The
// stream-chunk direction always lets the chunk through, so a slow policy
// service never stalls a stream, and reports the bypass on the verdict.
type GuardrailCounter struct {
	inner    guardrailEvaluator
	recorder *Recorder
}

// WithGuardrailMetrics wraps an evaluator so every verdict is counted.
func WithGuardrailMetrics(inner guardrailEvaluator, recorder *Recorder) GuardrailCounter {
	return GuardrailCounter{inner: inner, recorder: recorder}
}

func (g GuardrailCounter) EvaluatePre(ctx context.Context, bundle *domain.Bundle, req *domain.Request) (domain.GuardrailVerdict, error) {
	verdict, err := g.inner.EvaluatePre(ctx, bundle, req)
	g.recorder.RecordGuardrailVerdict(DirectionRequest, countedVerdict(verdict, err, bundle.Config.Guardrails.RequestFailOpen))
	return verdict, err
}

func (g GuardrailCounter) EvaluatePost(ctx context.Context, bundle *domain.Bundle, req *domain.Request, resp *domain.Response) (domain.GuardrailVerdict, error) {
	verdict, err := g.inner.EvaluatePost(ctx, bundle, req, resp)
	failsOpen := bundle.Config.Guardrails.AnswerFailsOpen(resp.Streamed)
	g.recorder.RecordGuardrailVerdict(DirectionResponse, countedVerdict(verdict, err, failsOpen))
	return verdict, err
}

func (g GuardrailCounter) EvaluateChunk(ctx context.Context, bundle *domain.Bundle, req *domain.Request, chunk []byte) (domain.GuardrailVerdict, error) {
	verdict, err := g.inner.EvaluateChunk(ctx, bundle, req, chunk)
	g.recorder.RecordGuardrailVerdict(DirectionStreamChunk, countedVerdict(verdict, err, true))
	return verdict, err
}

// countedVerdict is the label an evaluation counts under. failsOpen says whether
// the call goes on when the guardrail gave no verdict.
func countedVerdict(verdict domain.GuardrailVerdict, err error, failsOpen bool) string {
	switch {
	case err != nil && !failsOpen:
		return VerdictBlock
	case err != nil || verdict.FailedOpen:
		return VerdictFailOpen
	}
	return VerdictLabel(verdict.Action)
}
