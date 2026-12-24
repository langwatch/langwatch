package app

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/langwatch/langwatch/services/langyagent/domain"
	"github.com/langwatch/langwatch/services/langyagent/internal/frames"
)

const (
	testIdle = 400 * time.Millisecond
	testMax  = time.Hour
)

// watched builds a watchdog whose cancel is counted.
func watched(maxTurn, idle time.Duration) (*turnWatchdog, *atomic.Int32) {
	var cancels atomic.Int32
	return newTurnWatchdog(maxTurn, idle, func() { cancels.Add(1) }), &cancels
}

// @scenario "A turn that produces nothing but heartbeats is stopped as idle"
func TestTurnWatchdog_HeartbeatsAloneDoNotKeepATurnAlive(t *testing.T) {
	w, cancels := watched(testMax, testIdle)
	defer w.Stop()

	deadline := time.Now().Add(4 * testIdle)
	for time.Now().Before(deadline) {
		w.Observe(okf(frames.Heartbeat()))
		time.Sleep(testIdle / 20)
	}

	_, code, tripped := w.Tripped()
	if !tripped || code != turnIdleCode {
		t.Fatalf("Tripped = %q/%v, want %q", code, tripped, turnIdleCode)
	}
	if cancels.Load() != 1 {
		t.Errorf("cancel called %d times, want 1", cancels.Load())
	}
}

func TestTurnWatchdog_OutputKeepsATurnAlive(t *testing.T) {
	w, cancels := watched(testMax, testIdle)
	defer w.Stop()

	deadline := time.Now().Add(4 * testIdle)
	for time.Now().Before(deadline) {
		w.Observe(okf(frames.Delta("still working")))
		time.Sleep(testIdle / 20)
	}

	if _, _, tripped := w.Tripped(); tripped {
		t.Fatalf("a turn producing output must not trip the idle watchdog")
	}
	if cancels.Load() != 0 {
		t.Errorf("cancel called %d times, want 0", cancels.Load())
	}
}

// @scenario "A turn waiting on a long tool call is not stopped as idle"
func TestTurnWatchdog_AnOpenToolCallPausesTheIdleClock(t *testing.T) {
	w, _ := watched(testMax, testIdle)
	defer w.Stop()

	w.Observe(okf(frames.ToolStart("call-1", "bash", "", "pnpm eval", nil)))
	deadline := time.Now().Add(4 * testIdle)
	for time.Now().Before(deadline) {
		w.Observe(okf(frames.Heartbeat()))
		time.Sleep(testIdle / 20)
	}
	if _, _, tripped := w.Tripped(); tripped {
		t.Fatalf("an open tool call must pause the idle watchdog")
	}

	w.Observe(okf(frames.ToolEnd("call-1", "bash", nil, false, "done", 0)))
	time.Sleep(3 * testIdle)
	if _, code, tripped := w.Tripped(); !tripped || code != turnIdleCode {
		t.Fatalf("after the tool ends the idle clock runs again, got %q/%v", code, tripped)
	}
}

// @scenario "A turn runs for as long as the operator's turn limit allows"
func TestTurnWatchdog_TheTurnLimitStopsEvenABusyTurn(t *testing.T) {
	w, cancels := watched(3*testIdle, testIdle)
	defer w.Stop()

	deadline := time.Now().Add(6 * testIdle)
	for time.Now().Before(deadline) {
		w.Observe(okf(frames.Delta("still working")))
		time.Sleep(testIdle / 20)
	}

	_, code, tripped := w.Tripped()
	if !tripped || code != turnTimeoutCode {
		t.Fatalf("Tripped = %q/%v, want %q", code, tripped, turnTimeoutCode)
	}
	if cancels.Load() != 1 {
		t.Errorf("cancel called %d times, want 1 (the first trip wins)", cancels.Load())
	}
}

func TestTurnWatchdog_StopDisarmsBothClocks(t *testing.T) {
	w, cancels := watched(testIdle, testIdle)
	w.Stop()
	time.Sleep(3 * testIdle)
	if _, _, tripped := w.Tripped(); tripped || cancels.Load() != 0 {
		t.Fatalf("a stopped watchdog must never trip")
	}
}

// heartbeatOnlyWorker streams heartbeats until its context is canceled, the
// shape of a wedged agent whose ticker keeps beating.
type heartbeatOnlyWorker struct{ fakeWorker }

func (w *heartbeatOnlyWorker) StreamEvents(ctx context.Context, sink ChatSink) error {
	ticker := time.NewTicker(testIdle / 20)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			_ = sink.Emit(okf(frames.Heartbeat()))
		}
	}
}

// lockedStream is a captureStream safe for the stream goroutine and the drive.
type lockedStream struct {
	mu      sync.Mutex
	emitted []frames.Frame
}

func (s *lockedStream) Emit(f frames.Frame) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.emitted = append(s.emitted, f)
	return nil
}
func (s *lockedStream) Close() error { return nil }

type lockedRelay struct{ stream *lockedStream }

func (r *lockedRelay) Open(context.Context, string, string, string, string, string, string) (FrameStream, error) {
	return r.stream, nil
}

// @scenario "A turn that produces nothing but heartbeats is stopped as idle"
func TestApp_Turn_IdleWatchdogEndsAWedgedTurnWithTheIdleCode(t *testing.T) {
	worker := &heartbeatOnlyWorker{fakeWorker{claimOK: true}}
	relay := &lockedRelay{stream: &lockedStream{}}
	pool := &fakePool{worker: worker}
	application := New(
		WithWorkerPool(pool),
		WithFrameRelay(relay),
		WithTurnLimits(testMax, testIdle),
	)

	done := make(chan struct{})
	go func() {
		defer close(done)
		runTurn(t, application, req())
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the idle watchdog never ended the turn")
	}

	relay.stream.mu.Lock()
	defer relay.stream.mu.Unlock()
	var code string
	for _, f := range relay.stream.emitted {
		var e struct {
			Type string `json:"type"`
			Code string `json:"code"`
		}
		_ = json.Unmarshal([]byte(f.JSON()), &e)
		if e.Type == "error" {
			code = e.Code
		}
	}
	if code != turnIdleCode {
		t.Fatalf("terminal error code = %q, want %q (frames %v)", code, turnIdleCode, frameTypes(relay.stream.emitted))
	}
	if worker.released != 1 {
		t.Errorf("worker released %d times, want 1", worker.released)
	}
	if len(pool.killed) != 1 || pool.killed[0] != req().ConversationID {
		t.Errorf("killed workers = %v, want the wedged turn's worker recycled", pool.killed)
	}
}

type countingFinalizer struct{ calls atomic.Int32 }

func (f *countingFinalizer) Finalize(context.Context, string, string, TurnResult) error {
	f.calls.Add(1)
	return nil
}

// @scenario "A worker that checkpoints on shutdown leaves the same turn running"
func TestApp_Turn_HandoffPostsNoDurableFinal(t *testing.T) {
	worker := &fakeWorker{claimOK: true, streamErr: domain.ErrTurnHandedOff}
	relay := &fakeRelay{}
	finalizer := &countingFinalizer{}
	application := New(WithWorkerPool(&fakePool{worker: worker}), WithFrameRelay(relay), WithFinalizer(finalizer))

	r := req()
	r.TurnID = "turn-1"
	runTurn(t, application, r)
	time.Sleep(50 * time.Millisecond)

	if n := finalizer.calls.Load(); n != 0 {
		t.Fatalf("a handed-off turn posted %d durable finals; the control plane revives it instead", n)
	}
	if has(frameTypes(relay.stream.emitted), "error") || has(frameTypes(relay.stream.emitted), "final") {
		t.Errorf("a handed-off turn must push no terminal frame, got %v", frameTypes(relay.stream.emitted))
	}
}

func TestTurnWatchdog_IdleFireRacingWorkDoesNotTrip(t *testing.T) {
	w, cancels := watched(testMax, testIdle)
	defer w.Stop()
	w.Observe(okf(frames.Delta("fresh work")))
	w.tripIdle()
	if cancels.Load() != 0 {
		t.Fatal("an idle fire right after work stopped the turn")
	}
	if _, _, tripped := w.Tripped(); tripped {
		t.Fatal("watchdog reported a trip after fresh work")
	}
}
