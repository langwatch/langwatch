package pipeline

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// How a held answer ended, as the hold metric labels it.
const (
	HoldReleased    = "released"
	HoldBlocked     = "blocked"
	HoldFailedOpen  = "failed_open"
	HoldUnavailable = "unavailable"
	HoldTooLarge    = "too_large"
)

// The two limits on held bytes, as the limit metric labels them.
const (
	HoldLimitAnswer  = "answer"
	HoldLimitGateway = "gateway"
)

// HoldLimits bounds the bytes of streamed answers held for a guardrail, for
// one answer and for every answer of this process. Zero means the default.
type HoldLimits struct {
	AnswerBytes  int64
	GatewayBytes int64
}

// Defaults of HoldLimits. ADR-295 has the reasoning.
const (
	DefaultHoldAnswerBytes  int64 = 8 << 20
	DefaultHoldGatewayBytes int64 = 64 << 20
)

// HoldRecorder counts held answers and the answers a limit was reached for.
type HoldRecorder interface {
	RecordGuardrailHold(outcome string, seconds float64)
	RecordGuardrailHoldLimit(limit string)
	// AddGuardrailHeldBytes adds a change to the bytes held now. A total could
	// arrive out of order from two answers that end together.
	AddGuardrailHeldBytes(delta int64)
}

// AnswerHold keeps a streamed answer back until the key's response guardrails
// have judged all of it (ADR-295). One is shared by every request.
type AnswerHold struct {
	limits   HoldLimits
	recorder HoldRecorder
	logger   *zap.Logger
	bytes    atomic.Int64
	answers  atomic.Int64
}

// NewAnswerHold builds the hold every request of the process shares.
func NewAnswerHold(limits HoldLimits, recorder HoldRecorder, logger *zap.Logger) *AnswerHold {
	if limits.AnswerBytes == 0 {
		limits.AnswerBytes = DefaultHoldAnswerBytes
	}
	if limits.GatewayBytes == 0 {
		limits.GatewayBytes = DefaultHoldGatewayBytes
	}
	return &AnswerHold{limits: limits, recorder: recorder, logger: logger}
}

// judgeHeld reads the whole stream, has the guardrails judge it, and returns the same chunks
// to send, or the refusal. It answers before any byte is sent to the caller.
func (g *guardrailChecks) judgeHeld(ctx context.Context, call *Call, inner domain.StreamIterator) (domain.StreamIterator, error) {
	h := g.hold
	held := &heldStream{inner: inner, hold: h}
	h.answers.Add(1)
	isSent := false
	defer func() {
		if !isSent {
			_ = held.Close()
		}
	}()
	for inner.Next(ctx) {
		held.keep(inner.Chunk())
		if held.limit != "" {
			err := h.overLimit(ctx, call, held)
			isSent = err == nil
			return held, err
		}
	}
	if err := h.unfinished(ctx, call, held); err != nil {
		return nil, err
	}
	if len(held.ends) == 0 {
		isSent = true
		return held, nil
	}

	checkStart := time.Now()
	verdict, err := g.Post(ctx, call.Bundle, call.Request, &domain.Response{
		Body: held.body, Usage: call.UnsentUsage, Streamed: true,
	})
	held.checked = time.Since(checkStart)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	refusal := guardrailOutcome(ctx, guardrailOutcomeInput{
		direction: "response", verdict: verdict, err: err,
		failOpen: call.Bundle.Config.Guardrails.StreamFailsOpen(), logger: h.logger,
	})
	h.record(ctx, holdOutcome(refusal, verdict.FailedOpen || err != nil), held)
	if refusal != nil {
		return nil, refusal
	}
	isSent = true
	return held, nil
}

// unfinished says why the stream ended before a whole answer could be judged: an
// exact check blocked a chunk, the caller left, or the provider broke off.
func (h *AnswerHold) unfinished(ctx context.Context, call *Call, held *heldStream) error {
	inner := held.inner
	if chunks, ok := inner.(*guardrailStreamWrapper); ok && chunks.blocked {
		h.record(ctx, HoldBlocked, held)
		held.settle()
		call.UnsentUsage = usageAtEnd(ctx, inner)
		return herr.New(ctx, domain.ErrGuardrailBlocked, herr.M{"message": chunks.blockMessage})
	}
	call.UnsentUsage = inner.Usage()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if inner.Err() != nil {
		return brokenStreamError(ctx, inner.Err())
	}
	return nil
}

// overLimit answers for an answer too large to hold. It was not judged, so it
// is refused, or sent on as it streams when every guardrail fails open.
func (h *AnswerHold) overLimit(ctx context.Context, call *Call, held *heldStream) error {
	limit := held.limit
	h.recorder.RecordGuardrailHoldLimit(limit)
	h.logger.Warn("guardrail_hold_limit",
		zap.String("limit", limit),
		zap.Int64("answer_bytes", int64(len(held.body))),
		zap.Int64("answer_limit_bytes", h.limits.AnswerBytes),
		zap.Int64("held_bytes", h.bytes.Load()),
		zap.Int64("gateway_limit_bytes", h.limits.GatewayBytes),
		zap.Int64("held_answers", h.answers.Load()),
		zap.String("project_id", call.Bundle.ProjectID),
		zap.String("virtual_key_id", call.Bundle.VirtualKeyID))
	cause := fmt.Errorf("the answer was not checked: it is over the %d bytes the gateway holds for one", h.limits.AnswerBytes)
	if limit == HoldLimitGateway {
		cause = fmt.Errorf("the answer was not checked: the gateway holds %d bytes of answers already", h.limits.GatewayBytes)
	}
	guardrails := call.Bundle.Config.Guardrails
	if guardrails.StreamFailsOpen() {
		named := fmt.Errorf("%s: %w", strings.Join(guardrails.StreamedIDs(), ", "), cause)
		h.logger.Warn("guardrail_fail_open", zap.String("direction", "response"), zap.String("limit", limit))
		recordGuardrailDegradation(ctx, "response", named)
		h.record(ctx, HoldFailedOpen, held)
		held.live = true
		return nil
	}
	h.record(ctx, HoldTooLarge, held)
	held.settle()
	call.UnsentUsage = usageAtEnd(ctx, held.inner)
	message := "the answer is too long for its guardrails to check"
	if limit == HoldLimitGateway {
		message = "the gateway is checking too many answers right now"
	}
	return herr.New(ctx, domain.ErrGuardrailUpstreamUnavailable, herr.M{"message": message}, cause).
		WithRetryable(limit == HoldLimitGateway)
}

// usageAtEnd reads the rest of a refused answer without keeping it, and returns
// what the provider counted. Most providers send that last, and bill for it.
func usageAtEnd(ctx context.Context, iter domain.StreamIterator) domain.Usage {
	if chunks, ok := iter.(*guardrailStreamWrapper); ok {
		iter = chunks.inner
	}
	more := iter.Next(ctx)
	for more {
		more = iter.Next(ctx)
	}
	return iter.Usage()
}

// brokenStreamError is the provider's own error, or a provider error when the
// stream broke off without one. The unjudged part of the answer is not sent.
func brokenStreamError(ctx context.Context, err error) error {
	var upstream *domain.UpstreamError
	var handled herr.E
	if errors.As(err, &upstream) || errors.As(err, &handled) {
		return err
	}
	return herr.New(ctx, domain.ErrProviderError, herr.M{"message": "the provider's stream broke off"}, err)
}

func holdOutcome(refusal error, unjudged bool) string {
	switch {
	case herr.IsCode(refusal, domain.ErrGuardrailBlocked):
		return HoldBlocked
	case refusal != nil:
		return HoldUnavailable
	case unjudged:
		return HoldFailedOpen
	}
	return HoldReleased
}

// record states how long the caller waited on top of the provider: from its
// first chunk until the answer was decided on. Its own time to first token is
// on the model's span, which closed before the check.
func (h *AnswerHold) record(ctx context.Context, outcome string, held *heldStream) {
	var waited time.Duration
	if !held.since.IsZero() {
		waited = time.Since(held.since)
	}
	h.recorder.RecordGuardrailHold(outcome, waited.Seconds())
	trace.SpanFromContext(ctx).SetAttributes(
		attribute.String("langwatch.guardrail.hold_outcome", outcome),
		attribute.Int64("langwatch.guardrail.hold_ms", waited.Milliseconds()),
		attribute.Int64("langwatch.guardrail.check_ms", held.checked.Milliseconds()),
	)
}

// heldStream is a held answer sent on chunk by chunk, as the provider cut it.
type heldStream struct {
	inner domain.StreamIterator
	hold  *AnswerHold
	// body is every kept chunk end to end; ends has where each one stops.
	body []byte
	ends []int
	sent int
	// since is when the first chunk was kept.
	since time.Time
	// checked is how long the guardrails took.
	checked time.Duration
	// limit is the limit the answer went over, if any.
	limit string
	// live is set when the answer went over a limit and fails open: what the
	// provider still sends follows the kept chunks as it arrives.
	live     bool
	isPassed bool
	settled  sync.Once
}

// keep adds a chunk and notes the limit it went over, if any. The chunk is
// kept either way: a stream that fails open still has to send it.
func (s *heldStream) keep(chunk []byte) {
	if s.since.IsZero() {
		s.since = time.Now()
	}
	s.body = append(s.body, chunk...)
	s.ends = append(s.ends, len(s.body))
	total := s.hold.bytes.Add(int64(len(chunk)))
	s.hold.recorder.AddGuardrailHeldBytes(int64(len(chunk)))
	switch {
	case int64(len(s.body)) > s.hold.limits.AnswerBytes:
		s.limit = HoldLimitAnswer
	case total > s.hold.limits.GatewayBytes:
		s.limit = HoldLimitGateway
	}
}

// settle frees the kept chunks and gives their bytes back to the process's
// budget, once.
func (s *heldStream) settle() {
	s.settled.Do(func() {
		freed := -int64(len(s.body))
		s.body, s.ends = nil, nil
		s.hold.answers.Add(-1)
		s.hold.bytes.Add(freed)
		s.hold.recorder.AddGuardrailHeldBytes(freed)
	})
}

func (s *heldStream) Next(ctx context.Context) bool {
	if s.sent < len(s.ends) {
		s.sent++
		return ctx.Err() == nil
	}
	s.settle()
	if !s.live {
		return false
	}
	s.isPassed = true
	return s.inner.Next(ctx)
}

func (s *heldStream) Chunk() []byte {
	if s.isPassed {
		return s.inner.Chunk()
	}
	if s.sent == 0 || s.sent > len(s.ends) {
		return nil
	}
	start := 0
	if s.sent > 1 {
		start = s.ends[s.sent-2]
	}
	return s.body[start:s.ends[s.sent-1]]
}

func (s *heldStream) Usage() domain.Usage { return s.inner.Usage() }
func (s *heldStream) Err() error          { return s.inner.Err() }

func (s *heldStream) Close() error {
	s.settle()
	return s.inner.Close()
}

// Unwrap exposes the provider's stream so its headers stay reachable.
func (s *heldStream) Unwrap() domain.StreamIterator { return s.inner }

// RawFraming says the chunks carry their own SSE framing, as the provider's do.
func (s *heldStream) RawFraming() bool {
	framer, ok := s.inner.(domain.RawFramer)
	return ok && framer.RawFraming()
}
