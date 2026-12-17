package workerpool

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/langyagent/adapters/egress"
	"github.com/langwatch/langwatch/services/langyagent/adapters/otelrelay"
	"github.com/langwatch/langwatch/services/langyagent/app"
	"github.com/langwatch/langwatch/services/langyagent/domain"
)

// Worker is the pool's bookkeeping for one worker subprocess. It satisfies
// app.Worker so the app orchestrator can drive a turn without importing this
// adapter.
type Worker struct {
	conversationID string
	// agent drives the turn on this worker's coding-agent process —
	// Post/Stream/Notify all route through it, so the pool never touches the
	// agent's wire protocol (adapters/pi implements it).
	agent app.CodingAgent
	// egress is the per-worker OUTBOUND egress handle (ADR-076) returned by the
	// egress guard's PrepareWorker: it carries the loopback forward-proxy port
	// the worker's HTTPS_PROXY points at (0 when the guard runs no proxy) and a
	// Close that tears the proxy down. Closed on every teardown path (kill /
	// exit / spawn failure), so it never outlives the worker or leaks across a
	// recycle.
	egress    egress.WorkerEgress
	sessionID string
	cmd       *exec.Cmd
	uid       uint32

	// otelRelay + otelToken are this worker's registration with the manager's
	// loopback telemetry/LLM relay (adapters/otelrelay): the token routes the
	// worker's OTLP export and mediated LLM calls to this conversation's entry.
	// The app updates the entry's turn trace context via SetTurnTraceContext at
	// each turn start; the pool Unregisters the token on every death path. nil
	// relay ⇒ unmediated worker (tests, partial wiring).
	otelRelay *otelrelay.Relay
	otelToken string

	// credSig is set at spawn and compared on each reuse. A mismatch means the
	// caller's capability set differs from this worker's — we must recreate the
	// worker rather than continue with stale env.
	credSig domain.CredentialSignature

	// apiKeyID + projectID + langwatchEndpoint are what is needed to revoke this
	// worker's session key when it dies, and nothing else. They are recorded at
	// spawn because that is the only moment we have them: the key itself goes into
	// the subprocess env and is never readable again, and later turns on a reused
	// worker deliberately arrive with no credentials at all. projectID scopes the
	// revoke to the key's own tenant (the control plane refuses a cross-project
	// revoke).
	//
	// The key's lifetime IS this worker's lifetime — it was injected at spawn and
	// a reused worker keeps it — so the worker is the right thing to hang the
	// revocation handle off.
	apiKeyID          string
	projectID         string
	langwatchEndpoint string

	// prewarmed records that a pre-warm, not a turn, spawned this worker. Set
	// once before the worker is published to the registry, immutable after, so
	// it is read without the lock. The manager's pre-first-frame status reads
	// it: a pre-warmed worker's first turn already has its boot behind it.
	prewarmed bool

	mu sync.Mutex
	// spawnedAt bounds the worker's life to its session key's (WorkerMaxAge).
	spawnedAt time.Time
	// lastSeen drives the idle reaper.
	lastSeen time.Time
	// retired is set, between turns only, when the pool takes the worker out of
	// service. A turn that acquired it just before gets ClaimBusy and is
	// re-dispatched onto a fresh worker instead of running on a dying one.
	retired bool
	// inFlight serializes turns on the same conversation. Two simultaneous
	// /worker requests for one conversationID would otherwise both subscribe to
	// the same /event stream and each terminate on the other's terminal event,
	// splicing replies. ClaimTurn/Release wrap it.
	inFlight bool
	// delivering counts finished turns whose final is still being delivered.
	// The worker takes new turns meanwhile and is not reaped or evicted; one
	// retired for age leaves the registry but is killed only once every such
	// delivery settles (afterDelivery).
	delivering    int
	afterDelivery func()
	// currentTurnID is the turnId currently in flight (empty when idle, or when an
	// older control plane sent none). It makes ClaimTurn turnId-idempotent: a
	// re-dispatch of the SAME turn is a benign no-op, not a second run.
	currentTurnID string
	// handled + handledRing are a bounded FIFO set of recently-completed turnIds,
	// so a re-dispatch that arrives AFTER a turn finished (the self-retry racing a
	// just-completed worker) is also a benign no-op. Capacity-bounded: a worker
	// serves many turns over its life and must not grow this without limit.
	handled     map[string]struct{}
	handledRing [recentTurnsCap]string
	handledNext int
	// promptDelivered flips when a PostMessage has SUCCEEDED on this worker's
	// session. It gates the history seed: the seed is folded into the session's
	// first delivered message only, because from then on the session's own
	// transcript carries it (and re-sending it would both bloat every later
	// message and churn the provider's cached prefix). Distinct from
	// HasServedTurn, which flips at Release even for a turn whose post FAILED:
	// a failed post delivered nothing, so the next attempt must seed again.
	promptDelivered bool
}

// recentTurnsCap bounds the per-worker recently-completed turnId set. Comfortably
// larger than any plausible in-flight-plus-retry window for one conversation.
const recentTurnsCap = 64

// compile-time proof Worker satisfies the app port.
var _ app.Worker = (*Worker)(nil)

// Touch updates the worker's idle timer. Called whenever a turn arrives or an
// imminent turn warms an already-running worker.
func (w *Worker) Touch() {
	w.mu.Lock()
	w.lastSeen = time.Now()
	w.mu.Unlock()
}

// overAgeQuietPeriod is how long an over-age worker must sit idle before the
// reaper retires it: a re-dispatch racing a just-finished turn must still find
// the worker that remembers the turn, or the turn would run twice.
const overAgeQuietPeriod = time.Minute

// retireIfStale retires the worker when no turn is in flight and it has been
// idle longer than idleCutoff, or is older than maxAge and quiet. An in-flight
// turn is never retired, however long it runs. maxAge <= 0 disables the age rule.
func (w *Worker) retireIfStale(idleCutoff, maxAge time.Duration) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	idleFor := time.Since(w.lastSeen)
	due := idleFor > idleCutoff || (w.overAgeLocked(maxAge) && idleFor > overAgeQuietPeriod)
	return w.retireBetweenTurnsLocked(due && w.delivering == 0)
}

// retireIfOverAge retires an over-age worker unless a turn is in flight or
// turnID is one it already ran, decided under one lock with ClaimTurn's state.
func (w *Worker) retireIfOverAge(maxAge time.Duration, turnID string) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.retireBetweenTurnsLocked(w.overAgeLocked(maxAge) && !w.ranTurnLocked(turnID))
}

// ranTurnLocked reports whether turnID is this worker's current or a recently
// completed turn. An empty turnID (older control plane) matches nothing.
func (w *Worker) ranTurnLocked(turnID string) bool {
	if turnID == "" {
		return false
	}
	if w.currentTurnID == turnID {
		return true
	}
	_, done := w.handled[turnID]
	return done
}

// overAge reports whether the worker has outlived maxAge (<= 0 disables).
func (w *Worker) overAge(maxAge time.Duration) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.overAgeLocked(maxAge)
}

func (w *Worker) overAgeLocked(maxAge time.Duration) bool {
	return maxAge > 0 && time.Since(w.spawnedAt) > maxAge
}

func (w *Worker) retireBetweenTurnsLocked(due bool) bool {
	if !due || w.inFlight {
		return false
	}
	w.retired = true
	return true
}

// idleSince reports the worker's idle state for capacity eviction: whether no
// turn is in flight, and when it was last active. Callers rank idle workers by
// lastSeen and take the least-recently-active one first.
func (w *Worker) idleSince() (idle bool, lastSeen time.Time) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return !w.inFlight && w.delivering == 0, w.lastSeen
}

// PinForDelivery keeps the worker out of retirement while a finished turn's
// final is delivered; the returned func ends the pin and may be called once.
func (w *Worker) PinForDelivery() func() {
	w.mu.Lock()
	w.delivering++
	w.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			w.mu.Lock()
			w.delivering--
			w.lastSeen = time.Now()
			var after func()
			if w.delivering == 0 {
				after, w.afterDelivery = w.afterDelivery, nil
			}
			w.mu.Unlock()
			if after != nil {
				after()
			}
		})
	}
}

// deferUntilDelivered holds kill back while a final is being delivered: it
// keeps kill for the last unpin and reports true, or reports false so the
// caller kills now.
func (w *Worker) deferUntilDelivered(kill func()) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.delivering == 0 {
		return false
	}
	w.afterDelivery = kill
	return true
}

// ClaimTurn takes turnId-idempotent ownership for one turn — the caller MUST call
// Release() when the turn is done (success or error) after a granted claim. See
// app.ClaimOutcome: the SAME turnId in flight or recently completed is a benign
// no-op (the self-retry re-drive of a merely-slow worker), a DIFFERENT turn is
// busy. An empty turnId degrades to the boolean in-flight guard.
func (w *Worker) ClaimTurn(turnID string) app.ClaimOutcome {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.inFlight {
		if turnID != "" && w.currentTurnID == turnID {
			return app.ClaimAlreadyHandled
		}
		return app.ClaimBusy
	}
	if turnID != "" {
		if _, done := w.handled[turnID]; done {
			return app.ClaimAlreadyHandled
		}
	}
	if w.retired {
		return app.ClaimBusy
	}
	w.inFlight = true
	w.currentTurnID = turnID
	return app.ClaimGranted
}

// holds reports whether turnID is the turn in flight. An empty id matches nothing.
func (w *Worker) holds(turnID string) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return turnID != "" && w.inFlight && w.currentTurnID == turnID
}

// HasServedTurn reports whether this worker has completed at least one turn.
// The manager words its pre-first-frame status off it: a worker that has never
// answered is genuinely waking up, one that has is a quick round-trip — and the
// two must not claim to be each other.
func (w *Worker) HasServedTurn() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.handled) > 0
}

// Prewarmed reports whether a pre-warm spawned this worker (see the field).
func (w *Worker) Prewarmed() bool {
	return w.prewarmed
}

// Release marks the worker idle again and records the turn as recently-handled so
// a re-dispatch arriving after completion is a benign no-op.
func (w *Worker) Release() {
	w.mu.Lock()
	if w.currentTurnID != "" {
		w.rememberHandled(w.currentTurnID)
	}
	w.inFlight = false
	w.currentTurnID = ""
	// Idle time starts when work finishes, not when the turn was claimed. Without
	// this, a nine-minute turn under a ten-minute timeout is killed one minute
	// after completion; a turn longer than the timeout can be killed mid-stream.
	w.lastSeen = time.Now()
	w.mu.Unlock()

	// Outside w.mu: the agent takes its own locks, and the turn is already
	// recorded as finished above. See app.TurnBoundary for what this clears.
	if boundary, ok := w.agent.(app.TurnBoundary); ok {
		boundary.TurnEnded()
	}
}

// rememberHandled records a completed turnId in the bounded FIFO set. Caller holds
// w.mu.
func (w *Worker) rememberHandled(turnID string) {
	if w.handled == nil {
		w.handled = make(map[string]struct{}, recentTurnsCap)
	}
	if _, ok := w.handled[turnID]; ok {
		return
	}
	if old := w.handledRing[w.handledNext]; old != "" {
		delete(w.handled, old)
	}
	w.handledRing[w.handledNext] = turnID
	w.handledNext = (w.handledNext + 1) % recentTurnsCap
	w.handled[turnID] = struct{}{}
}

// SetTurnTraceContext records the current turn's trace context on this
// worker's relay entry: the parent the worker's exported spans are re-parented
// under, and the traceparent injected on its mediated LLM calls. Called by the
// app at each turn start; a no-op without a relay.
func (w *Worker) SetTurnTraceContext(sc trace.SpanContext) {
	if w.otelRelay != nil {
		w.otelRelay.SetTurnContext(w.otelToken, sc)
	}
}

// ForwardTurnSpan emits the turn's customer-facing root span via the relay.
// No relay (mediation off) is a no-op, like SetTurnTraceContext.
func (w *Worker) ForwardTurnSpan(sc trace.SpanContext, start, end time.Time, failure *domain.TurnFailure) {
	if w.otelRelay != nil {
		w.otelRelay.ForwardTurnSpan(w.otelToken, sc, start, end, failure)
	}
}

// LastLLMError is the typed gateway herr this worker's most recent mediated
// LLM call failed with, if any — reset at each turn start. Read by the app
// when the agent reports a turn error so the terminal frame carries the real
// cause. Always absent without a relay (unmediated worker).
func (w *Worker) LastLLMError() (herr.E, bool) {
	if w.otelRelay == nil {
		return herr.E{}, false
	}
	return w.otelRelay.LastLLMError(w.otelToken)
}

// PostMessage queues a turn on the worker's agent session.
//
// historySeed is the control plane's conversation-so-far block. It is folded in
// AHEAD of the prompt on the session's first delivered message only
// (promptDelivered gates it): a fresh session must be told what the durable
// record already holds, and from that first message on the session's own
// transcript carries it, so later messages stay lean and the request prefix the
// provider caches stays byte-stable turn over turn. The flag flips only on a
// SUCCESSFUL post, so a failed first delivery seeds again on the retry.
//
// resumeToken (ADR-048) is the opaque checkpoint from a prior turn that handed
// off on shutdown; empty on a normal cold start. It is forwarded verbatim to
// the agent, never parsed by the manager.
func (w *Worker) PostMessage(ctx context.Context, system, prompt, historySeed, resumeToken string, images []domain.TurnImage) error {
	w.mu.Lock()
	if !w.promptDelivered && historySeed != "" {
		prompt = historySeed + "\n\n" + prompt
	}
	// The claimed turn's id rides the Turn so an agent whose wire protocol names
	// turns (pi) tags this exact turn, the id a later AbortTurn will name.
	turnID := w.currentTurnID
	w.mu.Unlock()
	err := w.agent.Post(ctx, w.sessionID, app.Turn{
		TurnID:      turnID,
		System:      system,
		Prompt:      prompt,
		ResumeToken: resumeToken,
		Images:      images,
	})
	if err == nil {
		w.mu.Lock()
		w.promptDelivered = true
		w.mu.Unlock()
	}
	return err
}

// NotifyShutdownImminent posts a shutdown-imminent notice to this worker's
// agent (ADR-048), asking it to checkpoint the in-flight turn and
// emit a terminal `handoff` frame before the process-group kill. deadline is the
// absolute instant the worker must checkpoint before.
func (w *Worker) NotifyShutdownImminent(ctx context.Context, deadline time.Time) error {
	return w.agent.NotifyShutdownImminent(ctx, w.sessionID, deadline)
}

// AbortTurn asks this worker's agent to abort the named in-flight turn, the
// worker half of Pool.CancelTurn (ADR-078). turnID-guarded under w.mu: only
// the turn actually in flight can be aborted, so a stale cancel (the user
// stopped a turn that already finished, and a new one started) can never halt
// the wrong generation. An empty turnID is a no-op: a cancel needs a name.
//
// The abort is an OPTIONAL agent capability (app.TurnAborter): an agent that
// does not implement it is a silent no-op, fail-open, so
// the stop stays truthful on the durable record and only the token burn
// continues. Best-effort by design: a failed abort is logged, never surfaced.
func (w *Worker) AbortTurn(ctx context.Context, turnID string) {
	if turnID == "" {
		return
	}
	w.mu.Lock()
	claimed := w.inFlight && w.currentTurnID == turnID
	w.mu.Unlock()
	if !claimed {
		return
	}
	aborter, ok := w.agent.(app.TurnAborter)
	if !ok {
		return
	}
	if err := aborter.AbortTurn(ctx, w.sessionID, turnID); err != nil {
		clog.Get(ctx).Warn("abort turn failed, the generation runs to completion on its own",
			zap.String("conversation", w.conversationID),
			zap.String("turn_id", turnID),
			zap.Error(err),
		)
	}
}

// isInFlight reports whether a turn currently owns this worker (Claimed but not
// yet Released). The shutdown-handoff step waits on this clearing so the
// in-flight turn's StreamEvents can forward the terminal `handoff` frame to the
// control plane before the drain kills the process group (ADR-048).
func (w *Worker) isInFlight() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.inFlight
}

// StreamEvents tails the worker's /event stream and forwards this session's
// events as ndjson into the sink until a terminal event lands or ctx is
// canceled.
func (w *Worker) StreamEvents(ctx context.Context, sink app.ChatSink) error {
	return w.agent.Stream(ctx, w.sessionID, sink)
}

// tombstoneWorkerHome atomically renames the per-worker home to a unique sibling
// path under sessionsRoot and returns that path for out-of-lock deletion. The
// rename is metadata-only (same directory) so it completes in microseconds while
// the pool lock is held; the caller then os.RemoveAll(tombstone) OUTSIDE the
// lock, off the pool-wide hot path (every Acquire/kill/reap/Status blocks on the
// lock, so the old in-lock tree-walk unlink stalled them all).
//
// Renaming — not deleting — under the lock still frees the canonical home path
// atomically, so the replacement-race invariant holds: a concurrent Acquire that
// creates a fresh home at the canonical path can't collide with our teardown,
// and the uniquely-named tombstone can't be clobbered by (or clobber) a new
// worker. The config.json inside holds the plaintext LangWatch API key and
// ${HOME}/work holds cloned repos, so the caller MUST delete the returned
// tombstone — nothing sensitive may linger on the pod volume.
//
// Returns "" (nothing to delete) when conversationID is invalid, the resolved
// path escapes SESSIONS_ROOT, the home is already gone, or the rename fails.
func tombstoneWorkerHome(ctx context.Context, sessionsRoot, conversationID string) string {
	if !domain.IsValidConversationID(conversationID) {
		return ""
	}
	workerHome := filepath.Join(sessionsRoot, conversationID)
	resolvedRoot, err := filepath.Abs(sessionsRoot)
	if err != nil {
		return ""
	}
	resolvedHome, err := filepath.Abs(workerHome)
	if err != nil {
		return ""
	}
	if !strings.HasPrefix(resolvedHome, resolvedRoot+string(filepath.Separator)) {
		return ""
	}
	// A leading dot + ".dead-<nanos>" suffix keeps the tombstone OUT of the
	// conversationID namespace (IsValidConversationID rejects dots), so it can
	// never collide with a live worker home or a future spawn's canonical path.
	tombstone := filepath.Join(sessionsRoot, fmt.Sprintf(".%s.dead-%d", conversationID, time.Now().UnixNano()))
	if err := os.Rename(workerHome, tombstone); err != nil {
		if !os.IsNotExist(err) {
			clog.Get(ctx).Warn("tombstone worker home failed",
				zap.String("conversation", conversationID),
				zap.Error(err),
			)
		}
		return ""
	}
	return tombstone
}
