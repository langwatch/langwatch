package workerpool

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/langyagent/adapters/egress"
	"github.com/langwatch/langwatch/services/langyagent/app"
	"github.com/langwatch/langwatch/services/langyagent/domain"
	"github.com/langwatch/langwatch/services/langyagent/internal/telemetry"
)

// newTestPool wires a Pool without touching the filesystem-bound construction
// path — New wipes SESSIONS_ROOT, which we don't want in a unit test. We
// instantiate the struct fields directly and exercise the allocator/state
// machinery in isolation.
func newTestPool(maxWorkers int) *Pool {
	return &Pool{
		maxWorkers: maxWorkers,
		telemetry:  telemetry.New(),
		egress:     egress.NewPassThrough(),
		baseCtx:    context.Background(),
		workers:    make(map[string]*Worker),
		parked:     make(map[*Worker]struct{}),
		spawnLocks: make(map[string]chan struct{}),
		uidToConv:  make(map[uint32]string),
		stopCh:     make(chan struct{}),
	}
}

func withLocked(p *Pool, fn func()) {
	p.mu.Lock()
	defer p.mu.Unlock()
	fn()
}

// conversation_97 and conversation_110 both hash to the same UID. Without
// probing, both workers would share a kernel identity and the chmod 0700
// cross-tenant boundary would collapse.
func TestPool_UIDAllocator_AvoidsHashCollision(t *testing.T) {
	collidingA := "conversation_97"
	collidingB := "conversation_110"
	if workerUIDFor(collidingA) != workerUIDFor(collidingB) {
		t.Fatalf("test premise broken: expected deterministic hash to collide for %q and %q", collidingA, collidingB)
	}

	p := newTestPool(64)
	var firstUID, secondUID uint32
	var firstErr, secondErr error
	withLocked(p, func() { firstUID, firstErr = p.reserveUIDLocked(collidingA) })
	withLocked(p, func() { secondUID, secondErr = p.reserveUIDLocked(collidingB) })

	if firstErr != nil || secondErr != nil {
		t.Fatalf("reserveUIDLocked errored: %v / %v", firstErr, secondErr)
	}
	if firstUID == secondUID {
		t.Fatalf("colliding conversations got same UID %d — allocator failed to probe", firstUID)
	}
	if firstUID != workerUIDFor(collidingA) {
		t.Errorf("first allocation should land on the preferred slot (%d), got %d", workerUIDFor(collidingA), firstUID)
	}
	if secondUID < workerUIDBase || secondUID >= workerUIDBase+workerUIDRange {
		t.Errorf("probed UID %d out of range", secondUID)
	}
}

func TestPool_UIDAllocator_PrefersDeterministicSlot(t *testing.T) {
	p := newTestPool(64)
	conv := "conv-x"
	preferred := workerUIDFor(conv)
	var got uint32
	withLocked(p, func() { got, _ = p.reserveUIDLocked(conv) })
	if got != preferred {
		t.Errorf("first reservation for free convId expected preferred slot %d, got %d", preferred, got)
	}
}

func TestPool_UIDAllocator_ReleaseFreesTheSlot(t *testing.T) {
	p := newTestPool(64)
	withLocked(p, func() {
		uid, _ := p.reserveUIDLocked("conv-a")
		// Releasing under a wrong convId is a no-op — protects against the
		// reaped-worker-deletes-replacement race.
		p.releaseUIDLocked(uid, "different-conv")
		if _, ok := p.uidToConv[uid]; !ok {
			t.Fatalf("releaseUIDLocked freed slot under wrong convId")
		}
		p.releaseUIDLocked(uid, "conv-a")
		if _, ok := p.uidToConv[uid]; ok {
			t.Fatalf("releaseUIDLocked failed to free slot")
		}
	})
}

func TestPool_UIDAllocator_ExhaustionSurfacesError(t *testing.T) {
	p := newTestPool(64)
	withLocked(p, func() {
		for slot := uint32(0); slot < workerUIDRange; slot++ {
			p.uidToConv[workerUIDBase+slot] = "occupied"
		}
		_, err := p.reserveUIDLocked("new-conv")
		if err == nil {
			t.Fatalf("expected ErrNoFreeUID when every slot is occupied, got nil")
		}
		if !herr.IsCode(err, domain.ErrNoFreeUID) {
			t.Errorf("expected herr(ErrNoFreeUID), got %v", err)
		}
	})
}

// kill() removes the registry entry and the old subprocess exits
// asynchronously; meanwhile a replacement worker can be spawned for the same
// conversationID — same home path. If the old exit watcher wipes the home
// unconditionally, it rm -rf's the replacement's freshly written config. Verify
// the wipe decision respects "did a replacement take our slot?".
func TestPool_OnWorkerExit_ReplacementHomeSurvives(t *testing.T) {
	sessionsRoot := t.TempDir()
	conv := "conv-respawn"
	homeDir := filepath.Join(sessionsRoot, conv)
	if err := os.MkdirAll(homeDir, 0o700); err != nil {
		t.Fatalf("setup tempdir: %v", err)
	}
	marker := filepath.Join(homeDir, "config.json")
	if err := os.WriteFile(marker, []byte("replacement-creds"), 0o600); err != nil {
		t.Fatalf("write marker: %v", err)
	}

	p := newTestPool(64)
	p.sessionsRoot = sessionsRoot

	oldCmd := &exec.Cmd{}
	newCmd := &exec.Cmd{}

	withLocked(p, func() {
		uid, err := p.reserveUIDLocked(conv)
		if err != nil {
			t.Fatalf("reserve uid: %v", err)
		}
		p.workers[conv] = &Worker{cmd: newCmd, uid: uid}
		go p.onWorkerExit(conv, oldCmd, uid)
	})

	for i := 0; i < 50; i++ {
		p.mu.Lock()
		_, stillThere := p.workers[conv]
		p.mu.Unlock()
		if stillThere {
			break
		}
	}

	p.mu.Lock()
	w, ok := p.workers[conv]
	p.mu.Unlock()
	if !ok {
		t.Fatalf("registry entry for %q was deleted by old exit watcher; replacement was lost", conv)
	}
	if w.cmd != newCmd {
		t.Fatalf("registry entry is not the replacement (cmd mismatch)")
	}

	got, err := os.ReadFile(marker)
	if err != nil {
		t.Fatalf("replacement marker was wiped by old exit watcher: %v", err)
	}
	if string(got) != "replacement-creds" {
		t.Fatalf("replacement marker content was changed: %q", string(got))
	}
}

// kill() ran, no replacement spawned yet. The old worker's exit watcher SHOULD
// wipe its home (otherwise we leak credentials on disk across pod lifetimes).
func TestPool_OnWorkerExit_EmptySlotWipesHome(t *testing.T) {
	sessionsRoot := t.TempDir()
	conv := "conv-reaped"
	homeDir := filepath.Join(sessionsRoot, conv)
	if err := os.MkdirAll(homeDir, 0o700); err != nil {
		t.Fatalf("setup tempdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(homeDir, "config.json"), []byte("dead-creds"), 0o600); err != nil {
		t.Fatalf("write marker: %v", err)
	}

	p := newTestPool(64)
	p.sessionsRoot = sessionsRoot

	oldCmd := &exec.Cmd{}
	var uid uint32
	withLocked(p, func() { uid, _ = p.reserveUIDLocked(conv) })

	p.onWorkerExit(conv, oldCmd, uid)

	if _, err := os.Stat(homeDir); !os.IsNotExist(err) {
		t.Fatalf("home dir %q should be wiped when slot is empty; stat err: %v", homeDir, err)
	}
}

// kill() removed the entry, a new spawn for the same conversationID begins
// (spawnLocks[X] set, setupWorkerHome writing into the home), but the new worker
// hasn't been committed to workers yet — so onWorkerExit sees an empty slot. The
// in-flight spawn must suppress the wipe.
func TestPool_OnWorkerExit_InflightSpawnSuppressesWipe(t *testing.T) {
	sessionsRoot := t.TempDir()
	conv := "conv-inflight"
	homeDir := filepath.Join(sessionsRoot, conv)
	if err := os.MkdirAll(homeDir, 0o700); err != nil {
		t.Fatalf("setup tempdir: %v", err)
	}
	marker := filepath.Join(homeDir, "credentials")
	if err := os.WriteFile(marker, []byte("new-creds-in-flight"), 0o600); err != nil {
		t.Fatalf("write marker: %v", err)
	}

	p := newTestPool(64)
	p.sessionsRoot = sessionsRoot

	oldCmd := &exec.Cmd{}
	var uid uint32
	withLocked(p, func() {
		uid, _ = p.reserveUIDLocked(conv)
		p.spawnLocks[conv] = make(chan struct{})
	})

	p.onWorkerExit(conv, oldCmd, uid)

	got, err := os.ReadFile(marker)
	if err != nil {
		t.Fatalf("in-flight spawn's marker was wiped by old exit watcher: %v", err)
	}
	if string(got) != "new-creds-in-flight" {
		t.Fatalf("marker content was changed: %q", string(got))
	}
}

func TestWorker_ClaimTurn_SerialisesConcurrentTurns(t *testing.T) {
	// Two simultaneous turns for the same conversation would both subscribe to the
	// worker's /event stream and each terminate on the other's terminal event.
	// ClaimTurn grants the first and busies a DIFFERENT second so the app can 409
	// it. (turnId idempotency itself is covered in claim_turn_test.go.)
	w := &Worker{}
	if w.ClaimTurn("t1") != app.ClaimGranted {
		t.Fatalf("first claim on a fresh worker should be granted")
	}
	if w.ClaimTurn("t2") != app.ClaimBusy {
		t.Fatalf("a different turn while still in-flight should be busy")
	}
	w.Release()
	if w.ClaimTurn("t3") != app.ClaimGranted {
		t.Fatalf("after release a fresh claim should be granted")
	}
}

// @scenario "A real turn's spawn evicts an idle worker at capacity"
func TestPool_Acquire_AtCapacityEvictsIdleWorkerForATurn(t *testing.T) {
	p := newTestPool(1)
	// One IDLE worker (a pre-warm nobody messaged, or a leftover between turns)
	// occupies the single slot.
	p.workers["existing"] = &Worker{conversationID: "existing"}
	_, err := p.Acquire(context.Background(), "new-conv", "", domain.Credentials{
		LangwatchAPIKey: "k", LLMVirtualKey: "vk", GatewayBaseURL: "g", LangwatchEndpoint: "e",
	})
	// The spawn itself fails in this environment (no sessions root); what the
	// eviction contract promises is that capacity was NOT the refusal and the
	// idle worker gave up its slot.
	if herr.IsCode(err, domain.ErrMaxWorkers) {
		t.Fatalf("a turn acquire must evict an idle worker instead of refusing at capacity, got %v", err)
	}
	p.mu.Lock()
	_, stillThere := p.workers["existing"]
	p.mu.Unlock()
	if stillThere {
		t.Fatalf("the idle worker should have been evicted to free the slot")
	}
}

// @scenario "A turn waits only when every worker is genuinely busy"
func TestPool_Acquire_AtCapacityAllBusyReturnsErrMaxWorkers(t *testing.T) {
	p := newTestPool(1)
	busy := &Worker{conversationID: "existing"}
	if busy.ClaimTurn("t1") != app.ClaimGranted {
		t.Fatalf("claiming the seeded worker's turn should be granted")
	}
	p.workers["existing"] = busy
	_, err := p.Acquire(context.Background(), "new-conv", "", domain.Credentials{
		LangwatchAPIKey: "k", LLMVirtualKey: "vk", GatewayBaseURL: "g", LangwatchEndpoint: "e",
	})
	if err == nil {
		t.Fatalf("expected ErrMaxWorkers when every worker is busy")
	}
	if !herr.IsCode(err, domain.ErrMaxWorkers) {
		t.Fatalf("expected herr(ErrMaxWorkers), got %v", err)
	}
}

// @scenario "A warm at capacity evicts the least-recently-active idle worker"
func TestPool_AcquireWarm_AtCapacityEvictsIdleWorker(t *testing.T) {
	p := newTestPool(1)
	// The slot holds an idle worker that HAS served a turn. Its conversation
	// survives in the persistent session store, so evicting it costs only a
	// cheap resume later — the newest warm follows the user's attention.
	served := &Worker{conversationID: "existing"}
	if served.ClaimTurn("t1") != app.ClaimGranted {
		t.Fatalf("claiming the seeded worker's turn should be granted")
	}
	served.Release()
	p.workers["existing"] = served
	_, err := p.AcquireWarm(context.Background(), "warm-conv", domain.Credentials{
		LangwatchAPIKey: "k", LLMVirtualKey: "vk", GatewayBaseURL: "g", LangwatchEndpoint: "e",
	})
	// The spawn itself fails in this environment (no sessions root); the
	// contract under test is that capacity was NOT the refusal and the idle
	// worker gave up its slot.
	if herr.IsCode(err, domain.ErrMaxWorkers) {
		t.Fatalf("a warm must evict an idle worker instead of refusing at capacity, got %v", err)
	}
	p.mu.Lock()
	_, stillThere := p.workers["existing"]
	p.mu.Unlock()
	if stillThere {
		t.Fatalf("the idle worker should have been evicted for the newer warm")
	}
}

// @scenario "A warm never disturbs a busy worker"
func TestPool_AcquireWarm_AtCapacityAllBusyRefuses(t *testing.T) {
	p := newTestPool(1)
	busy := &Worker{conversationID: "existing"}
	if busy.ClaimTurn("t1") != app.ClaimGranted {
		t.Fatalf("claiming the seeded worker's turn should be granted")
	}
	p.workers["existing"] = busy
	_, err := p.AcquireWarm(context.Background(), "warm-conv", domain.Credentials{
		LangwatchAPIKey: "k", LLMVirtualKey: "vk", GatewayBaseURL: "g", LangwatchEndpoint: "e",
	})
	if !herr.IsCode(err, domain.ErrMaxWorkers) {
		t.Fatalf("expected herr(ErrMaxWorkers) for a warm when every worker is busy, got %v", err)
	}
	p.mu.Lock()
	_, stillThere := p.workers["existing"]
	p.mu.Unlock()
	if !stillThere {
		t.Fatalf("a warm must never evict a worker that is running a turn")
	}
}

// @scenario "A warm never replaces the conversation's live worker"
func TestPool_AcquireWarm_CredentialMismatchReturnsLiveWorkerUntouched(t *testing.T) {
	p := newTestPool(4)
	creds := domain.Credentials{
		Model: "openai/gpt-5-mini", LangwatchAPIKey: "k", LLMVirtualKey: "vk",
		GatewayBaseURL: "g", LangwatchEndpoint: "e",
	}
	// The conversation's worker is MID-TURN when a background warm arrives
	// carrying a different model. Killing it here killed real replies in the
	// field ("pi worker process exited mid-turn"); the warm must yield.
	busy := &Worker{conversationID: "c", credSig: sigOf(creds)}
	if busy.ClaimTurn("t1") != app.ClaimGranted {
		t.Fatalf("claiming the seeded worker's turn should be granted")
	}
	p.workers["c"] = busy

	warmCreds := creds
	warmCreds.Model = "gemini/gemini-3.7-flash"
	got, err := p.AcquireWarm(context.Background(), "c", warmCreds)
	if err != nil {
		t.Fatalf("a mismatched warm should return the live worker, got error %v", err)
	}
	if got.(*Worker) != busy {
		t.Fatalf("a mismatched warm must return the conversation's live worker untouched")
	}
	p.mu.Lock()
	still := p.workers["c"]
	p.mu.Unlock()
	if still != busy {
		t.Fatalf("the live worker must not be killed or replaced by a warm")
	}
}

func TestPool_Acquire_ReusesWorkerWithMatchingSignature(t *testing.T) {
	p := newTestPool(4)
	creds := domain.Credentials{
		Model: "openai/gpt-5-mini", LangwatchAPIKey: "k", LLMVirtualKey: "vk",
		GatewayBaseURL: "g", LangwatchEndpoint: "e",
	}
	existing := &Worker{conversationID: "c", credSig: sigOf(creds)}
	p.workers["c"] = existing

	got, err := p.Acquire(context.Background(), "c", "", creds)
	if err != nil {
		t.Fatalf("Acquire on a matching existing worker should not error, got %v", err)
	}
	if got.(*Worker) != existing {
		t.Fatalf("Acquire should return the existing worker for a matching credential signature")
	}
	if active, _ := p.Status(); active != 1 {
		t.Fatalf("no new worker should have been spawned; active=%d", active)
	}
}

// The overriding P0 guarantee: a background goroutine panicking — e.g. a
// crashing worker-exit watcher — must NOT take the manager down. clog.Go (the
// helper every pool goroutine now launches through) recovers the panic; the
// pool stays alive and responsive afterwards.
func TestPool_SurvivesPanicInBackgroundGoroutine(t *testing.T) {
	p := newTestPool(4)

	recovered := make(chan struct{})
	clog.Go(p.baseCtx, "fake-crashing-watcher", func() {
		// The deferred close runs during panic unwinding; if the process crashed
		// instead of recovering, the test binary would die here and fail.
		defer close(recovered)
		panic("simulated worker-exit-watcher crash")
	})

	select {
	case <-recovered:
	case <-time.After(2 * time.Second):
		t.Fatal("panicking goroutine never unwound — clog.Go did not run it")
	}

	// The manager is still alive and responsive after the panic: Status takes the
	// pool lock and returns, which a dead process could never do.
	if active, capacity := p.Status(); active != 0 || capacity != 4 {
		t.Fatalf("pool Status after a background panic = (%d,%d), want (0,4)", active, capacity)
	}
	// And the pool's internal sweep machinery still runs without deadlock.
	p.reapIdle()
}

// @scenario "The session store survives the worker's teardown"
func TestPool_TombstoneLeavesSessionStashIntact(t *testing.T) {
	p := newTestPool(2)
	p.sessionsRoot = t.TempDir()
	conv := "langyconv_stash1"
	home := filepath.Join(p.sessionsRoot, conv)
	if err := os.MkdirAll(home, 0o700); err != nil {
		t.Fatalf("mkdir home: %v", err)
	}
	stash := p.piSessionDir(conv)
	if err := os.MkdirAll(stash, 0o700); err != nil {
		t.Fatalf("mkdir stash: %v", err)
	}
	sessionFile := filepath.Join(stash, "session.jsonl")
	if err := os.WriteFile(sessionFile, []byte("{}\n"), 0o600); err != nil {
		t.Fatalf("write session: %v", err)
	}

	tombstone := tombstoneWorkerHome(context.Background(), p.sessionsRoot, conv)
	if tombstone == "" {
		t.Fatalf("tombstone failed for a valid conversation home")
	}
	if _, err := os.Stat(home); !os.IsNotExist(err) {
		t.Fatalf("the home should be renamed away, stat err = %v", err)
	}
	if _, err := os.Stat(sessionFile); err != nil {
		t.Fatalf("the session file must survive the home's teardown: %v", err)
	}
}

// @scenario "A quiet conversation's session store is swept after a day"
func TestPool_SweepSessionStashes(t *testing.T) {
	p := newTestPool(2)
	p.sessionsRoot = t.TempDir()
	old := time.Now().Add(-sessionStashTTL - time.Hour)

	makeStash := func(conv string, mtime time.Time) string {
		dir := p.piSessionDir(conv)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatalf("mkdir stash: %v", err)
		}
		file := filepath.Join(dir, "session.jsonl")
		if err := os.WriteFile(file, []byte("{}\n"), 0o600); err != nil {
			t.Fatalf("write session: %v", err)
		}
		if err := os.Chtimes(file, mtime, mtime); err != nil {
			t.Fatalf("chtimes file: %v", err)
		}
		if err := os.Chtimes(dir, mtime, mtime); err != nil {
			t.Fatalf("chtimes dir: %v", err)
		}
		return dir
	}

	stale := makeStash("langyconv_stale1", old)
	// The directory is old but its session file was written minutes ago — an
	// active conversation whose stash dir simply never changed shape.
	recent := makeStash("langyconv_fresh1", old)
	now := time.Now()
	if err := os.Chtimes(filepath.Join(recent, "session.jsonl"), now, now); err != nil {
		t.Fatalf("chtimes: %v", err)
	}
	live := makeStash("langyconv_live11", old)
	withLocked(p, func() {
		p.workers["langyconv_live11"] = &Worker{conversationID: "langyconv_live11"}
	})

	p.sweepSessionStashes()

	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Errorf("the stale stash should be swept, stat err = %v", err)
	}
	if _, err := os.Stat(recent); err != nil {
		t.Errorf("a stash with a recent session write must be kept: %v", err)
	}
	if _, err := os.Stat(live); err != nil {
		t.Errorf("a live worker's stash must be kept: %v", err)
	}
}

// A watchdog that fires after its worker exited and a replacement took the
// conversation must not tear the replacement down, even when the replacement
// was redriven with the same turn id.
func TestPool_KillWedgedTurn_LeavesAReplacementAlone(t *testing.T) {
	p := newTestPool(64)
	conv := "conv-wedged"
	original := &Worker{conversationID: conv, inFlight: true, currentTurnID: "turn-1"}
	replacement := &Worker{conversationID: conv, inFlight: true, currentTurnID: "turn-1"}
	withLocked(p, func() { p.workers[conv] = replacement })

	p.KillWedgedTurn(conv, original)

	withLocked(p, func() {
		if p.workers[conv] != replacement {
			t.Fatalf("the replacement worker was removed by the old turn's watchdog")
		}
	})
}

// A worker delivering a finished turn's final takes the next turn, but is not
// retired until the delivery settles.
func TestWorker_PinnedForDeliveryTakesTheNextTurnButIsNotRetired(t *testing.T) {
	w := &Worker{conversationID: "conv-pinned", lastSeen: time.Now().Add(-time.Hour)}
	unpin := w.PinForDelivery()

	if w.retireIfStale(time.Minute, 0) {
		t.Fatalf("a worker delivering a final was retired")
	}
	if got := w.ClaimTurn("turn-2"); got != app.ClaimGranted {
		t.Fatalf("the next turn on a delivering worker = %v, want granted", got)
	}
	w.Release()

	unpin()
	unpin()
	w.mu.Lock()
	w.lastSeen = time.Now().Add(-time.Hour)
	w.mu.Unlock()
	if !w.retireIfStale(time.Minute, 0) {
		t.Fatalf("an idle worker whose delivery settled must be retirable")
	}
}

// An over-age worker delivering a final is retired for the next turn, which
// gets a fresh worker, but it is killed only once its final has landed.
func TestWorker_OverAgeWhilePinnedRetiresNowAndIsKilledAfterDelivery(t *testing.T) {
	w := &Worker{conversationID: "conv-old", spawnedAt: time.Now().Add(-7 * time.Hour), lastSeen: time.Now()}
	unpin := w.PinForDelivery()

	if !w.retireIfOverAge(6*time.Hour, "turn-next") {
		t.Fatalf("an over-age worker delivering a final must still be retired for the next turn")
	}
	killed := 0
	if !w.deferUntilDelivered(func() { killed++ }) {
		t.Fatalf("a worker delivering a final must not be killed at once")
	}
	if killed != 0 {
		t.Fatalf("the worker was killed before its final landed")
	}

	unpin()
	if killed != 1 {
		t.Fatalf("the retired worker must be killed once its final landed, killed %d times", killed)
	}
	if w.deferUntilDelivered(func() {}) {
		t.Fatalf("a worker with no delivery left must be killed at once")
	}
}
