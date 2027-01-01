package pipeline

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// scriptedStream plays chunks back, then ends with err.
type scriptedStream struct {
	chunks []string
	err    error
	raw    bool
	usage  domain.Usage
	// isUsageLast keeps usage back until the last chunk was read, as providers do.
	isUsageLast bool
	read        int
	closed      int
}

func (s *scriptedStream) Next(ctx context.Context) bool {
	if ctx.Err() != nil || s.read >= len(s.chunks) {
		return false
	}
	s.read++
	return true
}
func (s *scriptedStream) Chunk() []byte { return []byte(s.chunks[s.read-1]) }
func (s *scriptedStream) Usage() domain.Usage {
	if s.isUsageLast && s.read < len(s.chunks) {
		return domain.Usage{}
	}
	return s.usage
}
func (s *scriptedStream) Err() error       { return s.err }
func (s *scriptedStream) Close() error     { s.closed++; return nil }
func (s *scriptedStream) RawFraming() bool { return s.raw }

type holdLog struct {
	outcomes []string
	seconds  []float64
	limits   []string
	bytes    int64
	peak     int64
}

func (l *holdLog) RecordGuardrailHold(outcome string, seconds float64) {
	l.outcomes = append(l.outcomes, outcome)
	l.seconds = append(l.seconds, seconds)
}
func (l *holdLog) RecordGuardrailHoldLimit(limit string) { l.limits = append(l.limits, limit) }
func (l *holdLog) AddGuardrailHeldBytes(delta int64) {
	l.bytes += delta
	l.peak = max(l.peak, l.bytes)
}

// holdCase is one streamed call through the guardrail interceptor.
type holdCase struct {
	guardrails domain.GuardrailsConfig
	stream     *scriptedStream
	limits     HoldLimits
	post       GuardrailPostFunc
	chunk      GuardrailChunkFunc
	hold       *AnswerHold
}

type holdRun struct {
	iter     domain.StreamIterator
	err      error
	call     *Call
	record   *holdLog
	logs     *observer.ObservedLogs
	span     map[string]string
	judged   []*domain.Response
	sentOnce []string
}

func postOf(verdict domain.GuardrailVerdict, err error) GuardrailPostFunc {
	return func(context.Context, *domain.Bundle, *domain.Request, *domain.Response) (domain.GuardrailVerdict, error) {
		return verdict, err
	}
}

var allowed = domain.GuardrailVerdict{Action: domain.GuardrailAllow}

func runHold(ctx context.Context, test holdCase) *holdRun {
	core, logs := observer.New(zap.WarnLevel)
	run := &holdRun{record: &holdLog{}, logs: logs}
	if test.guardrails.Post == nil && test.guardrails.SlowStreamChunk == nil {
		test.guardrails.Post = []domain.GuardrailEntry{{ID: "guard_post"}}
	}
	if test.post == nil {
		test.post = postOf(allowed, nil)
	}
	if test.hold == nil {
		test.hold = NewAnswerHold(test.limits, run.record, zap.New(core))
	}
	post := func(ctx context.Context, b *domain.Bundle, req *domain.Request, resp *domain.Response) (domain.GuardrailVerdict, error) {
		run.judged = append(run.judged, resp)
		return test.post(ctx, b, req, resp)
	}
	exporter := tracetest.NewInMemoryExporter()
	ctx, span := sdktrace.NewTracerProvider(sdktrace.WithSyncer(exporter)).Tracer("test").Start(ctx, "request")
	run.call = &Call{
		Bundle:  &domain.Bundle{ProjectID: "project_1", Config: domain.BundleConfig{Guardrails: test.guardrails}},
		Request: &domain.Request{Body: []byte("{}")},
	}
	run.iter, run.err = Guardrail(GuardrailFuncs{Pre: allowingPre, Post: post, Chunk: test.chunk}, test.hold, zap.New(core)).
		Stream(func(context.Context, *Call) (domain.StreamIterator, error) { return test.stream, nil })(ctx, run.call)
	if run.err == nil {
		for run.iter.Next(ctx) {
			run.sentOnce = append(run.sentOnce, string(run.iter.Chunk()))
		}
		_ = run.iter.Close()
	}
	span.End()
	run.span = map[string]string{}
	for _, attr := range exporter.GetSpans()[0].Attributes {
		run.span[string(attr.Key)] = attr.Value.String()
	}
	return run
}

// @scenario "a passing check releases the streamed answer unchanged"
func TestHeldAnswerIsReleasedChunkByChunk(t *testing.T) {
	chunks := []string{"event: a\ndata: {\"x\":1}\n\n", "data: tool", "", "data: [DONE]\n\n"}
	stream := &scriptedStream{chunks: chunks, raw: true, usage: domain.Usage{PromptTokens: 3}}
	run := runHold(context.Background(), holdCase{stream: stream})

	require.NoError(t, run.err)
	assert.Equal(t, chunks, run.sentOnce)
	assert.Equal(t, 3, run.iter.Usage().PromptTokens)
	framer, ok := run.iter.(domain.RawFramer)
	require.True(t, ok)
	assert.True(t, framer.RawFraming())
	require.Len(t, run.judged, 1)
	assert.True(t, run.judged[0].Streamed)
	assert.Equal(t, strings.Join(chunks, ""), string(run.judged[0].Body))
	assert.Equal(t, []string{HoldReleased}, run.record.outcomes)
	assert.Equal(t, "released", run.span["langwatch.guardrail.hold_outcome"])
	assert.Contains(t, run.span, "langwatch.guardrail.hold_ms")
	assert.Contains(t, run.span, "langwatch.guardrail.check_ms")
	assert.Zero(t, run.record.bytes, "the held bytes are given back")
	assert.Positive(t, run.record.peak)
}

// @scenario "a failed check refuses the streamed answer before any of it is sent"
func TestHeldAnswerIsRefused(t *testing.T) {
	stream := &scriptedStream{chunks: []string{"secret"}, usage: domain.Usage{CompletionTokens: 9}}
	run := runHold(context.Background(), holdCase{
		stream: stream,
		post:   postOf(domain.GuardrailVerdict{Action: domain.GuardrailBlock, Message: "too rude"}, nil),
	})

	require.Error(t, run.err)
	assert.True(t, herr.IsCode(run.err, domain.ErrGuardrailBlocked))
	assert.Equal(t, 9, run.call.UnsentUsage.CompletionTokens, "the spend record states what was generated")
	assert.Equal(t, []string{HoldBlocked}, run.record.outcomes)
	assert.Zero(t, run.record.bytes)
	assert.Positive(t, stream.closed)
}

// @scenario "no verdict on a held answer follows the key's setting"
func TestHeldAnswerWithoutVerdict(t *testing.T) {
	unjudged := postOf(allowed, errors.New("no verdict in 12s"))

	closed := runHold(context.Background(), holdCase{stream: &scriptedStream{chunks: []string{"a"}}, post: unjudged})
	require.Error(t, closed.err)
	assert.True(t, herr.IsCode(closed.err, domain.ErrGuardrailUpstreamUnavailable))
	assert.Equal(t, []string{HoldUnavailable}, closed.record.outcomes)

	for _, guardrails := range []domain.GuardrailsConfig{
		{Post: []domain.GuardrailEntry{{ID: "g"}}, ResponseFailOpen: true},
		{SlowStreamChunk: []domain.GuardrailEntry{{ID: "slow"}}},
	} {
		open := runHold(context.Background(), holdCase{
			stream: &scriptedStream{chunks: []string{"a"}}, guardrails: guardrails, post: unjudged,
		})
		require.NoError(t, open.err)
		assert.Equal(t, []string{"a"}, open.sentOnce)
		assert.Equal(t, []string{HoldFailedOpen}, open.record.outcomes)
		assert.Equal(t, "true", open.span["langwatch.guardrail.fail_open"])
	}
}

// @scenario "a slow chunk guardrail holds the streamed answer"
func TestSlowChunkGuardrailHolds(t *testing.T) {
	run := runHold(context.Background(), holdCase{
		stream:     &scriptedStream{chunks: []string{"a", "b"}},
		guardrails: domain.GuardrailsConfig{SlowStreamChunk: []domain.GuardrailEntry{{ID: "slow"}}},
		chunk: func(context.Context, *domain.Bundle, *domain.Request, []byte) (domain.GuardrailVerdict, error) {
			t.Error("no chunk is judged on its own")
			return allowed, nil
		},
		post: postOf(domain.GuardrailVerdict{Action: domain.GuardrailBlock}, nil),
	})
	assert.True(t, herr.IsCode(run.err, domain.ErrGuardrailBlocked))
	require.Len(t, run.judged, 1)
	assert.Equal(t, "ab", string(run.judged[0].Body))
}

// @scenario "a chunk guardrail that blocks inside a hold refuses the whole answer"
func TestChunkBlockInsideAHold(t *testing.T) {
	block := func(_ context.Context, _ *domain.Bundle, _ *domain.Request, chunk []byte) (domain.GuardrailVerdict, error) {
		if string(chunk) == "bad" {
			return domain.GuardrailVerdict{Action: domain.GuardrailBlock, Message: "a banned word"}, nil
		}
		return allowed, nil
	}
	for _, chunks := range [][]string{{"good", "bad"}, {"bad", "more", "usage"}} {
		stream := &scriptedStream{chunks: chunks, usage: domain.Usage{CompletionTokens: 9}, isUsageLast: true}
		run := runHold(context.Background(), holdCase{
			stream: stream,
			guardrails: domain.GuardrailsConfig{
				Post:        []domain.GuardrailEntry{{ID: "post"}},
				StreamChunk: []domain.GuardrailEntry{{ID: "chunk"}},
			},
			chunk: block,
		})
		require.True(t, herr.IsCode(run.err, domain.ErrGuardrailBlocked))
		assert.Contains(t, run.err.Error(), "a banned word")
		assert.Empty(t, run.judged, "a refused answer is not sent for another check")
		assert.Equal(t, 9, run.call.UnsentUsage.CompletionTokens, "the usage at the end is recorded")
		assert.Zero(t, run.record.bytes)
		assert.Positive(t, stream.closed)
		require.Len(t, run.record.seconds, 1)
		assert.Less(t, run.record.seconds[0], 5.0)
	}
}

// @scenario "an answer over a hold limit is refused, or sent on unjudged when the key fails open"
func TestHoldLimits(t *testing.T) {
	failOpen := domain.GuardrailsConfig{Post: []domain.GuardrailEntry{{ID: "guard_post"}}, ResponseFailOpen: true}
	for _, test := range []struct {
		name      string
		limits    HoldLimits
		limit     string
		retryable bool
	}{
		{"one answer", HoldLimits{AnswerBytes: 5, GatewayBytes: 100}, HoldLimitAnswer, false},
		{"the whole gateway", HoldLimits{AnswerBytes: 100, GatewayBytes: 5}, HoldLimitGateway, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			refused := runHold(context.Background(), holdCase{
				stream: &scriptedStream{
					chunks: []string{"1234", "5678", "9"}, usage: domain.Usage{CompletionTokens: 9}, isUsageLast: true,
				},
				limits: test.limits,
			})
			assert.Equal(t, 9, refused.call.UnsentUsage.CompletionTokens, "the usage at the end is recorded")
			require.True(t, herr.IsCode(refused.err, domain.ErrGuardrailUpstreamUnavailable))
			var refusal herr.E
			require.ErrorAs(t, refused.err, &refusal)
			assert.Equal(t, test.retryable, refusal.Retryable)
			assert.Empty(t, refused.judged)
			assert.Equal(t, []string{test.limit}, refused.record.limits)
			assert.Equal(t, []string{HoldTooLarge}, refused.record.outcomes)
			assert.Zero(t, refused.record.bytes)
			line := refused.logs.FilterMessage("guardrail_hold_limit").All()
			require.Len(t, line, 1)
			fields := line[0].ContextMap()
			assert.EqualValues(t, 8, fields["answer_bytes"])
			assert.EqualValues(t, 8, fields["held_bytes"])
			assert.EqualValues(t, 1, fields["held_answers"])

			open := runHold(context.Background(), holdCase{
				stream: &scriptedStream{chunks: []string{"1234", "5678", "9"}}, limits: test.limits, guardrails: failOpen,
			})
			require.NoError(t, open.err)
			assert.Equal(t, []string{"1234", "5678", "9"}, open.sentOnce)
			assert.Empty(t, open.judged)
			assert.Equal(t, []string{HoldFailedOpen}, open.record.outcomes)
			assert.Equal(t, "true", open.span["langwatch.guardrail.fail_open"])
			assert.Zero(t, open.record.bytes)
		})
	}
}

func TestKeptChunksAreFreedOnceSent(t *testing.T) {
	held := &heldStream{
		inner: &scriptedStream{chunks: []string{"live"}}, live: true,
		hold: NewAnswerHold(HoldLimits{}, &holdLog{}, zap.NewNop()),
	}
	held.hold.answers.Add(1)
	held.keep([]byte("kept"))
	require.True(t, held.Next(context.Background()))
	last := held.Chunk()
	require.True(t, held.Next(context.Background()))
	assert.Nil(t, held.body)
	assert.Equal(t, "kept", string(last))
	assert.Equal(t, "live", string(held.Chunk()))
	held.live, held.isPassed = false, false
	assert.Nil(t, held.Chunk(), "a freed chunk is not read again")
}

// @scenario "a caller that hangs up stops the check"
func TestHangUpDuringTheHold(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	stream := &scriptedStream{chunks: []string{"a"}}
	run := runHold(ctx, holdCase{
		stream: stream,
		post: func(ctx context.Context, _ *domain.Bundle, _ *domain.Request, _ *domain.Response) (domain.GuardrailVerdict, error) {
			cancel()
			<-ctx.Done()
			return allowed, ctx.Err()
		},
	})
	require.ErrorIs(t, run.err, context.Canceled)
	assert.Zero(t, run.record.bytes)
	assert.Positive(t, stream.closed)
}

// @scenario "a provider that breaks off while held is reported as its error"
func TestProviderErrorDuringTheHold(t *testing.T) {
	broken := runHold(context.Background(), holdCase{
		stream: &scriptedStream{chunks: []string{"a"}, err: errors.New("connection reset")},
	})
	assert.True(t, herr.IsCode(broken.err, domain.ErrProviderError))
	assert.Empty(t, broken.judged)
	assert.Zero(t, broken.record.bytes)

	own := &domain.UpstreamError{StatusCode: 529}
	upstream := runHold(context.Background(), holdCase{stream: &scriptedStream{err: own}})
	assert.ErrorIs(t, upstream.err, own)
}

func TestPanicDuringTheHoldGivesTheBytesBack(t *testing.T) {
	record := &holdLog{}
	hold := NewAnswerHold(HoldLimits{}, record, zap.NewNop())
	assert.Panics(t, func() {
		runHold(context.Background(), holdCase{
			hold: hold, stream: &scriptedStream{chunks: []string{strings.Repeat("x", 10)}},
			post: func(context.Context, *domain.Bundle, *domain.Request, *domain.Response) (domain.GuardrailVerdict, error) {
				panic("a bug")
			},
		})
	})
	assert.Zero(t, record.bytes)
	assert.EqualValues(t, 10, record.peak)
}

// @scenario "a key without a slow guardrail streams as the model writes"
func TestExactChunkGuardrailStreamsAsItComes(t *testing.T) {
	stream := &scriptedStream{chunks: []string{"a", "b"}}
	bundle := &domain.Bundle{Config: domain.BundleConfig{
		Guardrails: domain.GuardrailsConfig{StreamChunk: []domain.GuardrailEntry{{ID: "chunk"}}},
	}}
	post := func(context.Context, *domain.Bundle, *domain.Request, *domain.Response) (domain.GuardrailVerdict, error) {
		t.Error("the answer is not judged as a whole")
		return allowed, nil
	}
	iter, err := Guardrail(GuardrailFuncs{Pre: allowingPre, Post: post, Chunk: allowingChunk}, nil, zap.NewNop()).
		Stream(func(context.Context, *Call) (domain.StreamIterator, error) { return stream, nil })(
		context.Background(), &Call{Bundle: bundle, Request: &domain.Request{Body: []byte("{}")}})
	require.NoError(t, err)
	assert.Zero(t, stream.read, "nothing is read before the caller asks")
	require.True(t, iter.Next(context.Background()))
	assert.Equal(t, 1, stream.read)
	assert.True(t, bytes.Equal([]byte("a"), iter.Chunk()))
}
