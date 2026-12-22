package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/langyagent/domain"
	"github.com/langwatch/langwatch/services/langyagent/internal/frames"
)

// --- fakes ---

type fakePool struct {
	acquireErr error
	worker     Worker
	killed     []string
	liveWorker bool
	heldTurn   string
	// canceled records every CancelTurn as "conversationID/turnID".
	canceled []string
}

func (f *fakePool) HasLiveWorker(string, domain.CredentialSignature) bool { return f.liveWorker }

func (f *fakePool) Acquire(_ context.Context, _, _ string, _ domain.Credentials) (Worker, error) {
	if f.acquireErr != nil {
		return nil, f.acquireErr
	}
	return f.worker, nil
}
func (f *fakePool) AcquireWarm(ctx context.Context, id string, creds domain.Credentials) (Worker, error) {
	return f.Acquire(ctx, id, "", creds)
}
func (f *fakePool) Status() (int, int)                 { return 0, 0 }
func (f *fakePool) KillSessionVanished(id string)      { f.killed = append(f.killed, id) }
func (f *fakePool) KillWedgedTurn(id string, _ Worker) { f.killed = append(f.killed, id) }
func (f *fakePool) CancelTurn(conversationID, turnID string) {
	f.canceled = append(f.canceled, conversationID+"/"+turnID)
}
func (f *fakePool) HoldsTurn(_, turnID string) bool            { return f.heldTurn == turnID }
func (f *fakePool) StartReaper()                               {}
func (f *fakePool) ShutdownHandoff(context.Context, time.Time) {}
func (f *fakePool) Shutdown()                                  {}

type fakeWorker struct {
	claimOK          bool
	claimOutcomes    []ClaimOutcome
	claimed          int
	released         int
	pinned           int
	touched          int
	posted           int
	postErr          error
	gotPrompt        string
	gotHistorySeed   string
	gotResumeToken   string
	streamErr        error
	streamWrites     bool // emit one delta frame on the stream (happy path)
	blockUntilCancel bool // wait for ctx cancellation before returning (post-error path)
	// turnTraceContexts records every SetTurnTraceContext call, so tests can
	// assert the turn's trace context is pinned on the worker before the prompt.
	turnTraceContexts []trace.SpanContext
	// llmErr/llmErrOK stub LastLLMError — the captured gateway herr a mediated
	// LLM call failed with, riding the agent_error frame as a reason.
	llmErr   herr.E
	llmErrOK bool
	// servedTurn / prewarmed stub HasServedTurn and Prewarmed — they drive the
	// ready-status wording.
	servedTurn bool
	prewarmed  bool
	// forwardedFailure / forwardedTurnSpans record the deferred customer
	// turn-span forward: the failure it carried (nil on success) and that the
	// forward happened at all.
	forwardedFailure   *domain.TurnFailure
	forwardedTurnSpans int
}

func (w *fakeWorker) ClaimTurn(string) ClaimOutcome {
	w.claimed++
	if len(w.claimOutcomes) >= w.claimed {
		return w.claimOutcomes[w.claimed-1]
	}
	if w.claimOK {
		return ClaimGranted
	}
	return ClaimBusy
}
func (w *fakeWorker) Release() { w.released++ }
func (w *fakeWorker) PinForDelivery() func() {
	w.pinned++
	return func() { w.pinned-- }
}
func (w *fakeWorker) Touch()              { w.touched++ }
func (w *fakeWorker) HasServedTurn() bool { return w.servedTurn }
func (w *fakeWorker) Prewarmed() bool     { return w.prewarmed }
func (w *fakeWorker) ForwardTurnSpan(_ trace.SpanContext, _, _ time.Time, failure *domain.TurnFailure) {
	w.forwardedFailure = failure
	w.forwardedTurnSpans++
}

func (w *fakeWorker) SetTurnTraceContext(sc trace.SpanContext) {
	w.turnTraceContexts = append(w.turnTraceContexts, sc)
}
func (w *fakeWorker) LastLLMError() (herr.E, bool) { return w.llmErr, w.llmErrOK }
func (w *fakeWorker) PostMessage(_ context.Context, _, prompt, historySeed, resumeToken string, _ []domain.TurnImage) error {
	w.posted++
	w.gotPrompt = prompt
	w.gotHistorySeed = historySeed
	w.gotResumeToken = resumeToken
	return w.postErr
}
func (w *fakeWorker) StreamEvents(ctx context.Context, sink ChatSink) error {
	if w.streamWrites {
		_ = sink.Emit(okf(frames.Delta("hello")))
	}
	if w.blockUntilCancel {
		<-ctx.Done()
	}
	return w.streamErr
}

// fakeRelay hands out one captureStream per turn so a test can inspect the frames
// the turn pushed to the relay.
type fakeRelay struct{ stream *captureStream }

func (r *fakeRelay) Open(context.Context, string, string, string, string, string, string) (FrameStream, error) {
	r.stream = &captureStream{}
	return r.stream, nil
}

// frameTypes lists the `type` discriminant of each pushed frame, in order.
func frameTypes(fs []frames.Frame) []string {
	out := make([]string, 0, len(fs))
	for _, f := range fs {
		var p struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal([]byte(f.JSON()), &p)
		out = append(out, p.Type)
	}
	return out
}

func has(types []string, want string) bool {
	for _, t := range types {
		if t == want {
			return true
		}
	}
	return false
}

func newTestApp(pool WorkerPool, relay FrameRelay) *App {
	return New(WithWorkerPool(pool), WithFrameRelay(relay))
}

func req() ChatRequest {
	return ChatRequest{ConversationID: "c1", Prompt: "hi", RunToken: "rt-secret", Credentials: domain.Credentials{
		LangwatchAPIKey: "k", LLMVirtualKey: "vk", GatewayBaseURL: "g", LangwatchEndpoint: "e",
	}}
}

func TestApp_WarmRefreshesWorkerIdleDeadline(t *testing.T) {
	worker := &fakeWorker{}
	a := newTestApp(&fakePool{worker: worker}, nil)

	if err := a.Warm(context.Background(), "c1", req().Credentials); err != nil {
		t.Fatalf("Warm: %v", err)
	}
	if worker.touched != 1 {
		t.Fatalf("warm touches = %d, want 1", worker.touched)
	}
}

// A cancel is fire-and-forget by contract: the app hands it to the pool and
// returns nothing: the durable stopped terminal upstream already made the
// stop truthful, so there is no error a caller could act on.
func TestApp_CancelTurn_DelegatesToThePool(t *testing.T) {
	pool := &fakePool{}
	a := newTestApp(pool, nil)

	a.CancelTurn(context.Background(), "c1", "turn-1")

	if len(pool.canceled) != 1 || pool.canceled[0] != "c1/turn-1" {
		t.Fatalf("canceled = %v, want exactly c1/turn-1", pool.canceled)
	}
}

// A stop that lands while the worker is still starting finds nothing to abort,
// so the manager remembers the turn id: the dispatch that follows must not run
// the turn. The 202 (nil error, no-op runner) is deliberate — the turn is
// settled on the durable record, so the caller has nothing to re-drive.
//
// @scenario A stop before the worker starts still stops the turn
func TestApp_StartTurn_StoppedBeforeTheWorkerStartedDoesNotRun(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	pool := &fakePool{worker: worker}
	a := newTestApp(pool, &fakeRelay{})
	stopped := req()
	stopped.TurnID = "turn-stopped"

	a.CancelTurn(context.Background(), stopped.ConversationID, stopped.TurnID)

	run, err := a.StartTurn(context.Background(), stopped)
	if err != nil {
		t.Fatalf("StartTurn: %v", err)
	}
	run(context.Background())

	if worker.claimed != 0 {
		t.Errorf("a stopped turn must claim no worker, claimed %d times", worker.claimed)
	}
	if worker.posted != 0 {
		t.Errorf("a stopped turn must post no prompt, posted %d times", worker.posted)
	}
}

// Only the stopped turn is refused: the next question on the same conversation
// runs normally.
func TestApp_StartTurn_ADifferentTurnStillRunsAfterAStop(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	a := newTestApp(&fakePool{worker: worker}, &fakeRelay{})
	a.CancelTurn(context.Background(), "c1", "turn-stopped")

	next := req()
	next.TurnID = "turn-next"
	runTurn(t, a, next)

	if worker.claimed != 1 {
		t.Errorf("the following turn must claim the worker once, got %d", worker.claimed)
	}
}

// runTurn drives StartTurn's returned runner to completion synchronously (the
// transport runs it detached; the test does it in-line to observe the outcome).
func runTurn(t *testing.T, a *App, r ChatRequest) {
	t.Helper()
	run, err := a.StartTurn(context.Background(), r)
	if err != nil {
		t.Fatalf("StartTurn: %v", err)
	}
	run(context.Background())
}

// The turn's trace context is pinned on the worker's telemetry-relay entry
// BEFORE the prompt is posted, so host-mediated worker spans and mediated LLM
// calls are stitched under the right trace from the turn's first byte.
func TestApp_Turn_PinsTurnTraceContextOnWorker(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	a := newTestApp(&fakePool{worker: worker}, &fakeRelay{})

	// Simulate the transport's extracted traceparent: a remote span context on the
	// request ctx (the app runs with no tracer here, exactly like a telemetry-off
	// manager — the remote context alone must be enough).
	sc := trace.NewSpanContext(trace.SpanContextConfig{
		TraceID:    trace.TraceID{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16},
		SpanID:     trace.SpanID{1, 2, 3, 4, 5, 6, 7, 8},
		TraceFlags: trace.FlagsSampled,
		Remote:     true,
	})
	ctx := trace.ContextWithRemoteSpanContext(context.Background(), sc)

	run, err := a.StartTurn(ctx, req())
	if err != nil {
		t.Fatalf("StartTurn: %v", err)
	}
	run(ctx)

	if len(worker.turnTraceContexts) != 1 {
		t.Fatalf("SetTurnTraceContext calls = %d, want exactly 1", len(worker.turnTraceContexts))
	}
	if got := worker.turnTraceContexts[0]; got.TraceID() != sc.TraceID() || got.SpanID() != sc.SpanID() {
		t.Errorf("pinned trace context = %v/%v, want the request's %v/%v",
			got.TraceID(), got.SpanID(), sc.TraceID(), sc.SpanID())
	}
}

func TestApp_StartTurn_AtCapacityReturnsMaxWorkers(t *testing.T) {
	pool := &fakePool{acquireErr: herr.New(context.Background(), domain.ErrMaxWorkers, nil)}
	_, err := newTestApp(pool, &fakeRelay{}).StartTurn(context.Background(), req())
	if err == nil || !herr.IsCode(err, domain.ErrMaxWorkers) {
		t.Fatalf("at capacity must return herr(ErrMaxWorkers) (transport → 503), got %v", err)
	}
}

// @scenario "A keyless dispatch that needs a spawn is logged as the fallback, not an error"
func TestApp_StartTurn_KeylessSpawnLogsTheFallbackNotAnError(t *testing.T) {
	core, logs := observer.New(zapcore.DebugLevel)
	ctx := clog.Set(context.Background(), zap.New(core))
	pool := &fakePool{acquireErr: herr.New(ctx, domain.ErrCredentialsRequired, nil,
		errors.New("a worker must be spawned for this conversation, but no session key was supplied"))}

	_, err := newTestApp(pool, &fakeRelay{}).StartTurn(ctx, req())

	if err == nil || !herr.IsCode(err, domain.ErrCredentialsRequired) {
		t.Fatalf("a keyless spawn must still return herr(ErrCredentialsRequired) (transport → 428), got %v", err)
	}
	if n := logs.FilterLevelExact(zapcore.ErrorLevel).Len(); n != 0 {
		t.Errorf("the mint-and-retry fallback must not log at error level, got %d error lines", n)
	}
	if n := logs.FilterLevelExact(zapcore.InfoLevel).Len(); n != 1 {
		t.Errorf("the fallback must be logged once at info, got %d info lines", n)
	}
}

func TestApp_StartTurn_OtherAcquireFailuresLogAtError(t *testing.T) {
	core, logs := observer.New(zapcore.DebugLevel)
	ctx := clog.Set(context.Background(), zap.New(core))
	pool := &fakePool{acquireErr: herr.New(ctx, domain.ErrWorkerSpawn, nil)}

	_, _ = newTestApp(pool, &fakeRelay{}).StartTurn(ctx, req())

	if n := logs.FilterMessage("acquire worker failed").FilterLevelExact(zapcore.ErrorLevel).Len(); n != 1 {
		t.Errorf("a failed spawn must log at error level, got %d error lines", n)
	}
}

func TestApp_StartTurn_ConversationBusyReturns409(t *testing.T) {
	worker := &fakeWorker{claimOK: false}
	_, err := newTestApp(&fakePool{worker: worker}, &fakeRelay{}).StartTurn(context.Background(), req())
	if err == nil || !herr.IsCode(err, domain.ErrConversationBusy) {
		t.Fatalf("a busy conversation must return herr(ErrConversationBusy), got %v", err)
	}
	if worker.claimed != 1 {
		t.Errorf("StartTurn must attempt the claim exactly once, got %d", worker.claimed)
	}
}

func TestApp_StartTurn_DuplicateTurnIDPostsExactlyOnce(t *testing.T) {
	worker := &fakeWorker{
		claimOutcomes: []ClaimOutcome{ClaimGranted, ClaimAlreadyHandled},
		streamWrites:  true,
	}
	a := newTestApp(&fakePool{worker: worker}, &fakeRelay{})
	r := req()
	r.TurnID = "turn-stable"

	runTurn(t, a, r)
	runTurn(t, a, r)

	if worker.claimed != 2 {
		t.Fatalf("duplicate delivery claims = %d, want 2", worker.claimed)
	}
	if worker.posted != 1 {
		t.Fatalf("duplicate delivery PostMessage calls = %d, want exactly 1", worker.posted)
	}
	if worker.released != 1 {
		t.Fatalf("only the granted claim owns a release, got %d", worker.released)
	}
}

func TestApp_Turn_SessionVanishedRecyclesWorkerAndEmitsError(t *testing.T) {
	worker := &fakeWorker{
		claimOK:          true,
		postErr:          herr.New(context.Background(), domain.ErrSessionNotFound, nil),
		blockUntilCancel: true,
	}
	pool := &fakePool{worker: worker}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(pool, relay), req())

	if len(pool.killed) != 1 || pool.killed[0] != "c1" {
		t.Errorf("expected the vanished-session worker to be recycled, killed=%v", pool.killed)
	}
	if !has(frameTypes(relay.stream.emitted), "error") {
		t.Errorf("session-not-found must push a terminal error frame, got %v", frameTypes(relay.stream.emitted))
	}
	if worker.released != 1 {
		t.Errorf("worker must be released exactly once, got %d", worker.released)
	}
}

func TestApp_Turn_PostErrorEmitsErrorFrame(t *testing.T) {
	worker := &fakeWorker{claimOK: true, postErr: errors.New("boom-post"), blockUntilCancel: true}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	if !has(frameTypes(relay.stream.emitted), "error") {
		t.Errorf("a post error must push a terminal error frame, got %v", frameTypes(relay.stream.emitted))
	}
	if worker.released != 1 {
		t.Errorf("worker must be released exactly once, got %d", worker.released)
	}
}

func TestApp_Turn_StreamErrorEmitsWorkerStoppedFrame(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamErr: errors.New("boom-stream")}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	// The raw stream error is for the log ONLY — never the wire. The frame carries
	// the vetted `worker_stopped` code, which the control plane classifies into the
	// final "Langy's worker stopped" state, and a vetted message that does not leak
	// the internal error string.
	var sawWorkerStopped bool
	for _, f := range relay.stream.emitted {
		var e struct {
			Type  string `json:"type"`
			Error string `json:"error"`
			Code  string `json:"code"`
		}
		_ = json.Unmarshal([]byte(f.JSON()), &e)
		if e.Type == "error" {
			if e.Code != "worker_stopped" {
				t.Errorf("stream error frame must carry the worker_stopped code, got %q", e.Code)
			}
			if e.Error == "boom-stream" {
				t.Errorf("raw stream error must not reach the wire, got %q", e.Error)
			}
			sawWorkerStopped = true
		}
	}
	if !sawWorkerStopped {
		t.Errorf("stream error must push a terminal error frame, got %v", frameTypes(relay.stream.emitted))
	}
}

func TestApp_Turn_AgentErrorFrameCarriesTypedCauseChain(t *testing.T) {
	// The agent reported its own failure (an error terminal) and the LLM
	// proxy captured the gateway's typed herr for this turn. The wire frame must
	// be the vetted agent_error herr with the gateway's herr as a REASON — the
	// full typed chain the control plane deserializes into a DomainError — and
	// the raw agent prose must stay in the log, never on the wire.
	rawAgentProse := "AI_APICallError: something the agent made up"
	worker := &fakeWorker{
		claimOK:   true,
		streamErr: herr.NewLight(context.Background(), domain.ErrAgentError, nil, errors.New(rawAgentProse)),
		llmErr: herr.NewLight(context.Background(), "no_provider_configured",
			herr.M{"message": "no model provider configured", "http_status": 400}),
		llmErrOK: true,
	}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	var sawAgentError bool
	for _, f := range relay.stream.emitted {
		var e struct {
			Type  string         `json:"type"`
			Error string         `json:"error"`
			Code  string         `json:"code"`
			Herr  herr.ErrorBody `json:"herr"`
		}
		_ = json.Unmarshal([]byte(f.JSON()), &e)
		if e.Type != "error" {
			continue
		}
		sawAgentError = true
		if e.Code != "agent_error" {
			t.Errorf("frame code = %q, want agent_error", e.Code)
		}
		if e.Herr.Type != "agent_error" {
			t.Errorf("frame herr type = %q, want agent_error", e.Herr.Type)
		}
		if len(e.Herr.Reasons) != 1 || e.Herr.Reasons[0].Type != "no_provider_configured" {
			t.Fatalf("frame herr reasons = %+v, want the captured gateway herr", e.Herr.Reasons)
		}
		if e.Herr.Retryable {
			t.Errorf("a captured cause decides retry, want the agent_error herr not retryable")
		}
		if e.Herr.Reasons[0].Message != "no model provider configured" {
			t.Errorf("gateway reason message = %q", e.Herr.Reasons[0].Message)
		}
		if s := f.JSON(); strings.Contains(s, rawAgentProse) {
			t.Errorf("raw agent prose must never reach the wire: %s", s)
		}
	}
	if !sawAgentError {
		t.Errorf("agent error must push a terminal error frame, got %v", frameTypes(relay.stream.emitted))
	}
}

func TestApp_Turn_AgentErrorWithoutCapturedCauseStillEmitsTypedFrame(t *testing.T) {
	worker := &fakeWorker{
		claimOK:   true,
		streamErr: herr.NewLight(context.Background(), domain.ErrAgentError, nil, errors.New("raw prose")),
	}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	var sawAgentError bool
	for _, f := range relay.stream.emitted {
		var e struct {
			Type string         `json:"type"`
			Code string         `json:"code"`
			Herr herr.ErrorBody `json:"herr"`
		}
		_ = json.Unmarshal([]byte(f.JSON()), &e)
		if e.Type == "error" {
			sawAgentError = true
			if e.Code != "agent_error" || e.Herr.Type != "agent_error" {
				t.Errorf("frame = code %q / herr %q, want agent_error both", e.Code, e.Herr.Type)
			}
			if len(e.Herr.Reasons) != 0 {
				t.Errorf("no captured LLM error ⇒ no reasons on the wire, got %+v", e.Herr.Reasons)
			}
			if !e.Herr.Retryable {
				t.Errorf("no captured cause ⇒ nothing says a resend fails the same way, want retryable")
			}
		}
	}
	if !sawAgentError {
		t.Errorf("agent error must push a terminal error frame, got %v", frameTypes(relay.stream.emitted))
	}
}

// The customer-facing turn span must SHOW how the turn ended: the deferred
// forward carries nil on success and the vetted failure (code + client-safe
// message) on error — with the captured provider message when there is one,
// so the trace names the real failure instead of a generic wrapper.
func TestApp_Turn_ForwardsTurnSpanOutcome(t *testing.T) {
	turnCtx := func() context.Context {
		return trace.ContextWithRemoteSpanContext(context.Background(),
			trace.NewSpanContext(trace.SpanContextConfig{
				TraceID:    trace.TraceID{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16},
				SpanID:     trace.SpanID{1, 2, 3, 4, 5, 6, 7, 8},
				TraceFlags: trace.FlagsSampled,
				Remote:     true,
			}))
	}
	drive := func(t *testing.T, worker *fakeWorker) {
		t.Helper()
		a := newTestApp(&fakePool{worker: worker}, &fakeRelay{})
		run, err := a.StartTurn(context.Background(), req())
		if err != nil {
			t.Fatalf("StartTurn: %v", err)
		}
		// The transport re-injects the extracted traceparent on the detached
		// runner ctx; with no tracer the remote context IS the turn span
		// context (the telemetry-off posture driveTurn documents).
		run(turnCtx())
		if worker.forwardedTurnSpans != 1 {
			t.Fatalf("turn span forwards = %d, want exactly one", worker.forwardedTurnSpans)
		}
	}

	t.Run("when the turn completes", func(t *testing.T) {
		worker := &fakeWorker{claimOK: true, streamWrites: true}
		drive(t, worker)
		if worker.forwardedFailure != nil {
			t.Errorf("a completed turn must forward no failure, got %+v", worker.forwardedFailure)
		}
	})

	t.Run("when the agent errors with a captured provider cause", func(t *testing.T) {
		providerMessage := "Your credit balance is too low to access the Anthropic API."
		worker := &fakeWorker{
			claimOK:   true,
			streamErr: herr.NewLight(context.Background(), domain.ErrAgentError, nil),
			llmErr: herr.E{Code: "llm_upstream_error", Meta: herr.M{
				"message": providerMessage, "http_status": 400,
			}},
			llmErrOK: true,
		}
		drive(t, worker)
		if worker.forwardedFailure == nil {
			t.Fatal("a failed turn must forward its failure")
		}
		if worker.forwardedFailure.Code != "agent_error" {
			t.Errorf("failure code = %q, want agent_error", worker.forwardedFailure.Code)
		}
		if worker.forwardedFailure.Message != providerMessage {
			t.Errorf("failure message = %q, want the provider's own message", worker.forwardedFailure.Message)
		}
	})

	t.Run("when the agent errors with no captured cause", func(t *testing.T) {
		worker := &fakeWorker{
			claimOK:   true,
			streamErr: herr.NewLight(context.Background(), domain.ErrAgentError, nil),
		}
		drive(t, worker)
		if worker.forwardedFailure == nil {
			t.Fatal("a failed turn must forward its failure")
		}
		if worker.forwardedFailure.Message != "the agent hit an error before finishing" {
			t.Errorf("failure message = %q, want the vetted generic line", worker.forwardedFailure.Message)
		}
	})

	t.Run("when the worker stream dies", func(t *testing.T) {
		worker := &fakeWorker{claimOK: true, streamErr: errors.New("boom-stream")}
		drive(t, worker)
		if worker.forwardedFailure == nil || worker.forwardedFailure.Code != "worker_stopped" {
			t.Fatalf("failure = %+v, want worker_stopped", worker.forwardedFailure)
		}
		if worker.forwardedFailure.Message == "boom-stream" {
			t.Error("the raw stream error must not become the customer span message")
		}
	})
}

func TestApp_Turn_HappyPathEmitsDeltaThenFinalAndReleases(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	types := frameTypes(relay.stream.emitted)
	if !has(types, "delta") {
		t.Errorf("the streamed delta must reach the relay, got %v", types)
	}
	if !has(types, "final") {
		t.Errorf("a completed turn must push a terminal final frame, got %v", types)
	}
	if has(types, "error") {
		t.Errorf("the happy path must push no error frame, got %v", types)
	}
	if !relay.stream.closed {
		t.Errorf("the relay stream must be closed at turn end")
	}
	if worker.claimed != 1 || worker.released != 1 {
		t.Errorf("worker must be claimed and released exactly once, got claimed=%d released=%d", worker.claimed, worker.released)
	}
}

// statusOf returns the FIRST status frame's text, or "" if none was emitted.
func statusOf(fs []frames.Frame) string {
	for _, f := range fs {
		var s struct {
			Type   string `json:"type"`
			Status string `json:"status"`
		}
		_ = json.Unmarshal([]byte(f.JSON()), &s)
		if s.Type == "status" {
			return s.Status
		}
	}
	return ""
}

// statusesOf returns every status frame's text, in the order emitted.
func statusesOf(fs []frames.Frame) []string {
	var out []string
	for _, f := range fs {
		var s struct {
			Type   string `json:"type"`
			Status string `json:"status"`
		}
		_ = json.Unmarshal([]byte(f.JSON()), &s)
		if s.Type == "status" {
			out = append(out, s.Status)
		}
	}
	return out
}

// requireThinkingNeverStartingUp asserts the turn opened with the thinking
// line and that no status frame, first or later, named a startup.
func requireThinkingNeverStartingUp(t *testing.T, emitted []frames.Frame) {
	t.Helper()
	if got := statusOf(emitted); got != statusThinking {
		t.Errorf("readiness status = %q, want %q", got, statusThinking)
	}
	for _, status := range statusesOf(emitted) {
		if status == statusStartingUp {
			t.Errorf("a turn on a worker that is already up must never say %q, got statuses %v", statusStartingUp, statusesOf(emitted))
		}
	}
}

// A worker that has never answered says it is starting up — never the
// connecting line, which would hide that a boot is happening.
// @scenario "A worker that has not served a turn yet says it is starting up"
func TestApp_Turn_NeverServedWorkerEmitsStartingUpStatus(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	if got := statusOf(relay.stream.emitted); got != statusStartingUp {
		t.Errorf("cold readiness status = %q, want %q", got, statusStartingUp)
	}
	if got := frameTypes(relay.stream.emitted); len(got) == 0 || got[0] != "status" {
		t.Errorf("the status must come before the first agent frame, got order %v", got)
	}
}

// A warm worker gets the thinking line — never the starting-up line, which
// would claim a boot that isn't happening. Its dispatch is a millisecond
// round-trip, so the window this status fills is the model working.
// @scenario "A warm worker goes straight to thinking"
func TestApp_Turn_WarmWorkerEmitsThinkingStatus(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true, servedTurn: true}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	requireThinkingNeverStartingUp(t, relay.stream.emitted)
}

// A pre-warmed worker's first turn thinks: its boot happened while the panel
// sat open, so "Starting Langy…" would name a startup the user never waited
// on.
// @scenario "A pre-warmed worker's first turn goes straight to thinking"
func TestApp_Turn_PrewarmedWorkerEmitsThinkingStatus(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true, prewarmed: true}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	requireThinkingNeverStartingUp(t, relay.stream.emitted)
}

// A follow-up whose worker was reaped respawns on the persisted session — the
// conversation already has replies (the dispatch carries a history seed), and
// "Starting Langy…" there reads as the workspace having vanished mid-chat.
// @scenario "A follow-up on a respawned worker goes straight to thinking"
func TestApp_Turn_FollowUpRespawnEmitsThinkingStatus(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	relay := &fakeRelay{}
	r := req()
	r.HistorySeed = "THE CONVERSATION SO FAR: earlier exchange"
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), r)

	requireThinkingNeverStartingUp(t, relay.stream.emitted)
}

// A turn resuming from a shutdown handoff (ADR-048) says it is picking the
// checkpointed turn back up, not cold-starting.
// @scenario "A resumed turn says it is picking up where it left off"
func TestApp_Turn_ResumeFromHandoffEmitsPickingUpStatus(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	relay := &fakeRelay{}
	r := req()
	r.ResumeToken = "resume-token-abc"
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), r)

	if got := statusOf(relay.stream.emitted); got != "Picking up where it left off…" {
		t.Errorf("resume readiness status = %q, want the picking-up line", got)
	}
}

func TestApp_Turn_AgentErrorWithRetryableCauseIsRetryable(t *testing.T) {
	worker := &fakeWorker{
		claimOK:   true,
		streamErr: herr.NewLight(context.Background(), domain.ErrAgentError, nil, errors.New("raw prose")),
		llmErr: herr.NewLight(context.Background(), "upstream_rate_limited",
			herr.M{"message": "rate limited"}).WithRetryable(true),
		llmErrOK: true,
	}
	relay := &fakeRelay{}
	runTurn(t, newTestApp(&fakePool{worker: worker}, relay), req())

	var errorFrames []herr.ErrorBody
	for _, f := range relay.stream.emitted {
		var e struct {
			Type string         `json:"type"`
			Herr herr.ErrorBody `json:"herr"`
		}
		_ = json.Unmarshal([]byte(f.JSON()), &e)
		if e.Type == "error" {
			errorFrames = append(errorFrames, e.Herr)
		}
	}
	if len(errorFrames) != 1 || errorFrames[0].Type != "agent_error" {
		t.Fatalf("want exactly one agent_error frame, got %+v", errorFrames)
	}
	if !errorFrames[0].Retryable {
		t.Errorf("a retryable captured cause must make the agent_error herr retryable")
	}
}

// fakeFinalizer stands in for the control-plane poster. It records whether the
// worker was still held when the final went out, and fails with err.
type fakeFinalizer struct {
	worker             *fakeWorker
	delay              time.Duration
	err                error
	calls              int
	releasedAtFinalize int
	pinnedAtFinalize   int
	// during runs while the final is being delivered, after the worker exited.
	during func()
}

func (f *fakeFinalizer) Finalize(context.Context, string, string, TurnResult) error {
	f.calls++
	f.releasedAtFinalize = f.worker.released
	f.pinnedAtFinalize = f.worker.pinned
	if f.during != nil {
		f.during()
	}
	time.Sleep(f.delay)
	return f.err
}

func reqWithTurn() ChatRequest {
	r := req()
	r.TurnID = "turn-1"
	r.ProjectID = "p1"
	return r
}

// A finished turn whose final is still being delivered (the control plane is
// restarting) keeps its worker and sends heartbeats until the final lands.
//
// @scenario "A finished answer is delivered once LangWatch is back from a restart"
func TestApp_Turn_PinsTheWorkerAndBeatsWhileTheFinalIsDelivered(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	relay := &fakeRelay{}
	fin := &fakeFinalizer{worker: worker, delay: 60 * time.Millisecond}
	a := New(WithWorkerPool(&fakePool{worker: worker}), WithFrameRelay(relay), WithFinalizer(fin))
	a.deliveryBeat = 10 * time.Millisecond

	runTurn(t, a, reqWithTurn())

	if fin.calls != 1 {
		t.Fatalf("finalize calls = %d, want 1", fin.calls)
	}
	if fin.releasedAtFinalize != 1 {
		t.Errorf("the claim must end before delivery so the next turn is taken, released = %d", fin.releasedAtFinalize)
	}
	if fin.pinnedAtFinalize != 1 {
		t.Errorf("the worker must stay pinned in service while its final is delivered")
	}
	if worker.released != 1 || worker.pinned != 0 {
		t.Errorf("released %d times, pinned %d after delivery; want 1 and 0", worker.released, worker.pinned)
	}
	if !has(frameTypes(relay.stream.emitted), "heartbeat") {
		t.Errorf("a turn delivering its final must keep beating, got %v", frameTypes(relay.stream.emitted))
	}
	if got := a.TurnState("c1", "turn-1"); got != TurnUnknown {
		t.Errorf("a delivered turn's state = %q, want unknown", got)
	}
}

func TestApp_TurnState_NamesAFinalThatNeverLanded(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	fin := &fakeFinalizer{worker: worker, err: errors.New("turn result undelivered")}
	a := New(WithWorkerPool(&fakePool{worker: worker}), WithFrameRelay(&fakeRelay{}), WithFinalizer(fin))

	runTurn(t, a, reqWithTurn())

	if got := a.TurnState("c1", "turn-1"); got != TurnUndelivered {
		t.Errorf("state = %q, want undelivered", got)
	}
	if worker.released != 1 {
		t.Errorf("the worker must be released after the give-up, got %d", worker.released)
	}
}

func TestApp_TurnState_HeldWhileTheWorkerHoldsTheTurn(t *testing.T) {
	a := newTestApp(&fakePool{heldTurn: "turn-1"}, nil)
	if got := a.TurnState("c1", "turn-1"); got != TurnHeld {
		t.Errorf("state = %q, want held", got)
	}
	if got := a.TurnState("c1", "turn-2"); got != TurnUnknown {
		t.Errorf("another turn's state = %q, want unknown", got)
	}
}

// A worker process can exit while its finished turn's final is still being
// retried; the pool no longer holds the turn, the manager still does.
//
// @scenario "A finished answer is delivered once LangWatch is back from a restart"
func TestApp_TurnState_HeldWhileTheFinalIsDeliveredAfterTheWorkerExited(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	var during TurnState
	fin := &fakeFinalizer{worker: worker}
	a := New(WithWorkerPool(&fakePool{worker: worker}), WithFrameRelay(&fakeRelay{}), WithFinalizer(fin))
	fin.during = func() { during = a.TurnState("c1", "turn-1") }

	runTurn(t, a, reqWithTurn())

	if during != TurnHeld {
		t.Errorf("state while delivering with no pool entry = %q, want held", during)
	}
	if got := a.TurnState("c1", "turn-1"); got != TurnUnknown {
		t.Errorf("state after the final landed = %q, want unknown", got)
	}
}

// stallingRelay opens streams that stop accepting frames once stalled is set:
// an Emit then blocks until the stream's own context ends, like a pipe write
// to a receiver that stopped reading.
type stallingRelay struct {
	stalled  atomic.Bool
	firstCtx atomic.Pointer[context.Context]
}

func (r *stallingRelay) Open(ctx context.Context, _, _, _, _, _, _ string) (FrameStream, error) {
	r.firstCtx.CompareAndSwap(nil, &ctx)
	return &stallingStream{ctx: ctx, relay: r}, nil
}

type stallingStream struct {
	ctx   context.Context
	relay *stallingRelay
}

func (s *stallingStream) Emit(frames.Frame) error {
	if !s.relay.stalled.Load() {
		return nil
	}
	<-s.ctx.Done()
	return s.ctx.Err()
}

func (s *stallingStream) Close() error { return nil }

// The first relay stream runs under the same cuttable lifetime as a reopen, so
// a heartbeat stuck on it cannot keep the turn's delivery from returning.
func TestApp_Turn_CutsAStalledFirstRelayAfterTheFinalIsDelivered(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamWrites: true}
	relay := &stallingRelay{}
	fin := &fakeFinalizer{worker: worker, delay: 60 * time.Millisecond}
	fin.during = func() { relay.stalled.Store(true) }
	a := New(WithWorkerPool(&fakePool{worker: worker}), WithFrameRelay(relay), WithFinalizer(fin))
	a.deliveryBeat = 5 * time.Millisecond
	a.beatJoin = 20 * time.Millisecond

	done := make(chan struct{})
	go func() {
		defer close(done)
		runTurn(t, a, reqWithTurn())
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatalf("the turn's delivery hung on a stalled first relay stream")
	}
	if first := relay.firstCtx.Load(); first == nil || (*first).Err() == nil {
		t.Errorf("the first relay stream was not cut when the turn's delivery ended")
	}
}
