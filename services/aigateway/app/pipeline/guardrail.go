package pipeline

import (
	"context"
	"errors"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/logsafe"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// GuardrailPreFunc evaluates guardrails before dispatch.
type GuardrailPreFunc func(ctx context.Context, bundle *domain.Bundle, req *domain.Request) (domain.GuardrailVerdict, error)

// GuardrailPostFunc evaluates guardrails after a sync response.
type GuardrailPostFunc func(ctx context.Context, bundle *domain.Bundle, req *domain.Request, resp *domain.Response) (domain.GuardrailVerdict, error)

// GuardrailChunkFunc evaluates guardrails on a single stream chunk.
type GuardrailChunkFunc func(ctx context.Context, bundle *domain.Bundle, req *domain.Request, chunk []byte) (domain.GuardrailVerdict, error)

// GuardrailFuncs are the three moments a guardrail can judge.
type GuardrailFuncs struct {
	Pre   GuardrailPreFunc
	Post  GuardrailPostFunc
	Chunk GuardrailChunkFunc
}

// guardrailChecks runs a key's guardrails around a dispatch.
type guardrailChecks struct {
	GuardrailFuncs
	hold   *AnswerHold
	logger *zap.Logger
}

// Guardrail creates an interceptor that evaluates pre/post guardrails. A
// streamed answer with a response guardrail is held until it is judged; one
// with only fast chunk guardrails streams, each chunk judged on its way.
func Guardrail(funcs GuardrailFuncs, hold *AnswerHold, logger *zap.Logger) Interceptor {
	checks := &guardrailChecks{GuardrailFuncs: funcs, hold: hold, logger: logger}
	return Interceptor{
		Name: "guardrails",
		Sync: func(next DispatchFunc) DispatchFunc {
			return func(ctx context.Context, call *Call) (*domain.Response, error) {
				if !guardrailsApply(call) {
					return next(ctx, call)
				}
				return checks.sync(ctx, call, next)
			}
		},
		Stream: func(next StreamFunc) StreamFunc {
			return func(ctx context.Context, call *Call) (domain.StreamIterator, error) {
				if !guardrailsApply(call) {
					return next(ctx, call)
				}
				return checks.stream(ctx, call, next)
			}
		},
	}
}

func (g *guardrailChecks) sync(ctx context.Context, call *Call, next DispatchFunc) (*domain.Response, error) {
	if err := g.checkRequest(ctx, call); err != nil {
		return nil, err
	}
	resp, err := next(ctx, call)
	if err != nil {
		return nil, err
	}
	if len(call.Bundle.Config.Guardrails.Post) == 0 {
		return resp, nil
	}
	call.UnsentUsage = resp.Usage
	verdict, err := g.Post(ctx, call.Bundle, call.Request, resp)
	if blockErr := guardrailOutcome(ctx, guardrailOutcomeInput{
		direction: "response",
		verdict:   verdict,
		err:       err,
		failOpen:  call.Bundle.Config.Guardrails.ResponseFailOpen,
		logger:    g.logger,
	}); blockErr != nil {
		return nil, blockErr
	}
	return resp, nil
}

func (g *guardrailChecks) stream(ctx context.Context, call *Call, next StreamFunc) (domain.StreamIterator, error) {
	if err := g.checkRequest(ctx, call); err != nil {
		return nil, err
	}
	iter, err := next(ctx, call)
	if err != nil {
		return nil, err
	}
	// Synthesized speech is audio bytes: there is no text in a chunk for a
	// guardrail to judge, and the request text was judged above.
	if call.Request.Type == domain.RequestTypeSpeech {
		return iter, nil
	}
	guardrails := call.Bundle.Config.Guardrails
	if len(guardrails.StreamChunk) > 0 {
		iter = &guardrailStreamWrapper{
			inner:  iter,
			chunk:  g.Chunk,
			bundle: call.Bundle,
			req:    call.Request,
			logger: g.logger,
			isHeld: guardrails.HoldsStream(),
		}
	}
	if guardrails.HoldsStream() {
		return g.judgeHeld(ctx, call, iter)
	}
	return iter, nil
}

// checkRequest judges the request before anything is sent to the provider.
func (g *guardrailChecks) checkRequest(ctx context.Context, call *Call) error {
	if err := call.MaterializeBody(); err != nil {
		return err
	}
	verdict, err := g.Pre(ctx, call.Bundle, call.Request)
	return guardrailOutcome(ctx, guardrailOutcomeInput{
		direction: "request",
		verdict:   verdict,
		err:       err,
		failOpen:  call.Bundle.Config.Guardrails.RequestFailOpen,
		logger:    g.logger,
	})
}

// guardrailsApply reports whether the key has guardrails that can judge this
// call, and records the skip when they cannot.
func guardrailsApply(call *Call) bool {
	if !call.Bundle.Config.Guardrails.HasAny() {
		return false
	}
	if reason := guardrailsNotApplicable(call.Request.Type); reason != "" {
		stampGuardrailsNotApplied(call, reason)
		return false
	}
	return true
}

// guardrailsNotApplicable names the request types a guardrail cannot judge,
// and why, or "" for every type it can.
//
// A realtime session mint carries a session declaration, not a prompt, and
// the conversation itself never passes through the gateway. Running the
// key's guardrails against that body would pass a check on content nobody
// spoke yet and report protection over a socket the gateway cannot see. The
// caller is told so on the response, because a silently skipped guardrail is
// the failure that looks exactly like a working one.
func guardrailsNotApplicable(t domain.RequestType) string {
	if t == domain.RequestTypeRealtimeSession {
		return "realtime_session"
	}
	return ""
}

// stampGuardrailsNotApplied records the skip for the response header.
func stampGuardrailsNotApplied(call *Call, reason string) {
	call.Meta.Update(func(m *Meta) { m.GuardrailsNotApplied = reason })
}

type guardrailOutcomeInput struct {
	direction string
	verdict   domain.GuardrailVerdict
	err       error
	failOpen  bool
	logger    *zap.Logger
}

// guardrailOutcome turns a guardrail evaluation into either nil (proceed) or the
// error that stops the request.
//
// An evaluation that could not complete is not the same as one that passed.
// Guardrails default to fail-closed so that a control plane outage or a wire
// mismatch cannot quietly disable a protection the operator switched on. A
// virtual key opts into fail-open per direction when availability matters more
// than enforcement. Stream chunks are the deliberate exception and always fail
// open, so a slow policy service never stalls a user's stream.
func guardrailOutcome(ctx context.Context, in guardrailOutcomeInput) error {
	if in.err != nil {
		if in.failOpen {
			in.logger.Warn("guardrail_fail_open",
				zap.String("direction", in.direction), zap.String("cause", logsafe.Cause(in.err)))
			recordGuardrailDegradation(ctx, in.direction, in.err)
			return nil
		}
		in.logger.Error("guardrail_fail_closed",
			zap.String("direction", in.direction), zap.String("cause", logsafe.Cause(in.err)))
		// The client gets a fixed message. The underlying error names the
		// control plane host and its failure detail, which belongs in the log
		// and the span, not in a response body an API caller can read. A check
		// that timed out may answer the next time, so the client may retry.
		message, isRetryable := "guardrail could not be evaluated", true
		// An evaluator that ran and gave no verdict says why, in words meant
		// for the caller, and mostly does the same the next time.
		var unjudged *domain.GuardrailUnjudgedError
		if errors.As(in.err, &unjudged) && unjudged.Reason != "" {
			message, isRetryable = unjudged.Reason, false
		}
		return herr.New(ctx, domain.ErrGuardrailUpstreamUnavailable, herr.M{
			"message": message,
		}, in.err).WithRetryable(isRetryable)
	}
	if in.verdict.Action == domain.GuardrailBlock {
		return herr.New(ctx, domain.ErrGuardrailBlocked, herr.M{"message": in.verdict.Message})
	}
	if in.verdict.FailedOpen {
		cause := errors.New(in.verdict.FailOpenReason)
		in.logger.Warn("guardrail_fail_open",
			zap.String("direction", in.direction), zap.String("cause", logsafe.Cause(cause)))
		recordGuardrailDegradation(ctx, in.direction, cause)
	}
	return nil
}

// recordGuardrailDegradation stamps a fail-open bypass onto the active span.
// A key or a guardrail set to fail open trades enforcement for availability, and the
// operator has to be able to see when that trade actually fired. A log line
// alone is not enough: the request that skipped its guardrail is the one being
// traced.
func recordGuardrailDegradation(ctx context.Context, direction string, cause error) {
	span := trace.SpanFromContext(ctx)
	if !span.SpanContext().IsValid() {
		return
	}
	span.SetAttributes(
		attribute.Bool("langwatch.guardrail.fail_open", true),
		attribute.String("langwatch.guardrail.direction", direction),
	)
	span.AddEvent("guardrail_fail_open", trace.WithAttributes(
		attribute.String("langwatch.guardrail.direction", direction),
		attribute.String("langwatch.guardrail.cause", cause.Error()),
	))
}

// guardrailStreamWrapper evaluates chunk-level guardrails on each chunk.
type guardrailStreamWrapper struct {
	inner   domain.StreamIterator
	chunk   GuardrailChunkFunc
	bundle  *domain.Bundle
	req     *domain.Request
	logger  *zap.Logger
	blocked bool
	// isHeld leaves the stream open after a block: the hold reads its usage.
	isHeld bool
	// blockMessage is the blocking guardrail's reason.
	blockMessage string
	// failedOpen is set by the first chunk let through without a verdict.
	failedOpen bool
}

func (w *guardrailStreamWrapper) Next(ctx context.Context) bool {
	if w.blocked {
		return false
	}
	if !w.inner.Next(ctx) {
		return false
	}
	verdict, err := w.chunk(ctx, w.bundle, w.req, w.inner.Chunk())
	if err == nil && verdict.Action == domain.GuardrailBlock {
		w.blocked = true
		w.blockMessage = verdict.Message
		if !w.isHeld {
			_ = w.inner.Close()
		}
		return false
	}
	if err == nil && verdict.FailedOpen {
		err = errors.New(verdict.FailOpenReason)
	}
	if err != nil {
		w.recordFailOpen(ctx, err)
	}
	return true
}

// recordFailOpen reports the stream's first unjudged chunk in the log and on
// the span. Once per stream: a slow evaluator would otherwise log every chunk.
func (w *guardrailStreamWrapper) recordFailOpen(ctx context.Context, cause error) {
	if w.failedOpen {
		return
	}
	w.failedOpen = true
	w.logger.Warn("guardrail_fail_open",
		zap.String("direction", "stream_chunk"), zap.String("cause", logsafe.Cause(cause)))
	recordGuardrailDegradation(ctx, "stream_chunk", cause)
}

func (w *guardrailStreamWrapper) Chunk() []byte       { return w.inner.Chunk() }
func (w *guardrailStreamWrapper) Usage() domain.Usage { return w.inner.Usage() }
func (w *guardrailStreamWrapper) Err() error          { return w.inner.Err() }
func (w *guardrailStreamWrapper) Close() error        { return w.inner.Close() }

// Unwrap exposes the wrapped iterator so its optional extensions stay
// reachable (domain.StreamHeadersOf).
func (w *guardrailStreamWrapper) Unwrap() domain.StreamIterator { return w.inner }

// RawFraming delegates to the inner iterator so writers can still
// detect raw-framed (Gemini passthrough) streams through wrapper chains.
func (w *guardrailStreamWrapper) RawFraming() bool {
	if rf, ok := w.inner.(domain.RawFramer); ok {
		return rf.RawFraming()
	}
	return false
}
