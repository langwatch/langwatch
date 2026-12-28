package app

import (
	"encoding/json"
	"sync"
	"time"

	"github.com/langwatch/langwatch/services/langyagent/internal/frames"
)

// Default turn limits, used when the App is built without WithTurnLimits.
const (
	DefaultMaxTurn  = 4 * time.Hour
	DefaultTurnIdle = 20 * time.Minute
)

// Error codes the watchdog's trip becomes on the turn's terminal error frame.
const (
	turnTimeoutCode = "turn_timeout"
	turnIdleCode    = "turn_idle"
)

// turnWatchdog stops a turn that ran past the turn limit, or that produced
// nothing but heartbeats for longer than the idle limit while no tool call was
// open. Heartbeats tick on a timer whatever the agent is doing, so they never
// count as work. An open tool call pauses the idle clock; the turn limit still
// applies. A trip cancels the stream; driveTurn reads Tripped afterwards.
type turnWatchdog struct {
	idle   time.Duration
	cancel func()

	mu        sync.Mutex
	maxTimer  *time.Timer
	idleTimer *time.Timer
	openTools map[string]struct{}
	idleSince time.Time
	code      string
	stopped   bool
}

func newTurnWatchdog(maxTurn, idle time.Duration, cancel func()) *turnWatchdog {
	w := &turnWatchdog{
		idle:      idle,
		cancel:    cancel,
		openTools: map[string]struct{}{},
		idleSince: time.Now(),
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.maxTimer = time.AfterFunc(maxTurn, func() { w.trip(turnTimeoutCode) })
	w.idleTimer = time.AfterFunc(idle, w.tripIdle)
	return w
}

// watchdogFrame is the slice of a frame the watchdog reads.
type watchdogFrame struct {
	Type  string `json:"type"`
	ID    string `json:"id"`
	Phase string `json:"phase"`
}

// Observe records one emitted frame: any frame but a heartbeat is work and
// restarts the idle clock, unless a tool call is still open.
func (w *turnWatchdog) Observe(f frames.Frame) {
	var view watchdogFrame
	if err := json.Unmarshal([]byte(f.JSON()), &view); err != nil || view.Type == "heartbeat" {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.stopped || w.code != "" {
		return
	}
	if view.Type == "tool" {
		switch view.Phase {
		case "start":
			w.openTools[view.ID] = struct{}{}
		case "end":
			delete(w.openTools, view.ID)
		}
	}
	w.idleTimer.Stop()
	w.idleSince = time.Now()
	if len(w.openTools) == 0 {
		w.idleTimer.Reset(w.idle)
	}
}

// tripIdle rechecks under the lock: a timer that fired while Observe was
// recording work must not stop a turn that is no longer idle.
func (w *turnWatchdog) tripIdle() {
	w.tripIf(turnIdleCode, func() bool {
		return len(w.openTools) == 0 && time.Since(w.idleSince) >= w.idle
	})
}

func (w *turnWatchdog) trip(code string) {
	w.tripIf(code, func() bool { return true })
}

// tripIf records the trip under the same lock as its check, so no work can
// land between the two.
func (w *turnWatchdog) tripIf(code string, due func() bool) {
	w.mu.Lock()
	if w.stopped || w.code != "" || !due() {
		w.mu.Unlock()
		return
	}
	w.code = code
	w.mu.Unlock()
	w.cancel()
}

// Tripped reports the vetted message and code of a trip, if the watchdog
// stopped the turn.
func (w *turnWatchdog) Tripped() (message, code string, tripped bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	switch w.code {
	case turnTimeoutCode:
		return "the turn ran past its time limit", turnTimeoutCode, true
	case turnIdleCode:
		return "the turn stopped producing output", turnIdleCode, true
	}
	return "", "", false
}

// Stop releases the timers once the turn has ended; a later fire is a no-op.
func (w *turnWatchdog) Stop() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.stopped = true
	w.maxTimer.Stop()
	w.idleTimer.Stop()
}
