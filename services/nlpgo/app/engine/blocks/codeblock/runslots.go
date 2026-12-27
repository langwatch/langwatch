package codeblock

import (
	"context"
	"io/fs"
	"math"
	"runtime"
	"slices"
	"sync"
	"time"
)

const (
	// runsPerLimitedCPU is the default for each CPU of a container's limit. A
	// short run is nearly all CPU, so more at once only makes each one slower.
	// Still several, because code that waits on the network uses no CPU.
	runsPerLimitedCPU = 4
	// minRunsLimited lets a second run start on a fraction of a CPU.
	minRunsLimited = 2
	// runsPerCPU is the default for each CPU where the container names no limit.
	runsPerCPU = 8
)

// runLimitOf is how many runs may be in progress at once in a container whose
// files are under root. A Lambda function runs one invocation at a time, so its
// runs share the CPU only inside one workflow, and it keeps the wider default.
func runLimitOf(root fs.FS, onLambda bool, configured int) int {
	if onLambda {
		return maxRunsFor(configured, 0)
	}
	return maxRunsFor(configured, cpuLimitOf(root))
}

// maxRunsFor is the limit an operator configured, or the default from the CPU
// limit of the container. With none (0), it counts the CPUs the process may
// use, at least 2. A non-positive number means none was configured.
func maxRunsFor(configured int, cpuLimit float64) int {
	if configured > 0 {
		return configured
	}
	unlimited := runsPerCPU * max(2, runtime.GOMAXPROCS(0))
	if cpuLimit <= 0 {
		return unlimited
	}
	return min(unlimited, max(minRunsLimited, int(math.Ceil(runsPerLimitedCPU*cpuLimit))))
}

// livePerBackground is how many live runs may start in a row while a background
// run waits. The next turn is then the background run's, so it always advances.
const livePerBackground = 3

type backgroundKey struct{}

// WithBackground marks a run nobody waits for, such as a queued online
// evaluation. Runs somebody waits for take a free slot before it.
func WithBackground(ctx context.Context) context.Context {
	return context.WithValue(ctx, backgroundKey{}, true)
}

// IsBackground reports whether WithBackground marked the run.
func IsBackground(ctx context.Context) bool {
	background, _ := ctx.Value(backgroundKey{}).(bool)
	return background
}

// unnamedDeadline is how long a caller that names no deadline is taken to wait:
// the application's HTTP client gives up on a silent engine after 5 minutes.
const unnamedDeadline = 5 * time.Minute

// patienceOf is how long a run waits for a slot: half of its own limit or of
// what the caller's deadline leaves, whichever is sooner, so the caller still
// gets the busy answer and a run that starts has time left.
func patienceOf(ctx context.Context, limit time.Duration) time.Duration {
	left := unnamedDeadline
	if deadline, ok := ctx.Deadline(); ok {
		left = time.Until(deadline)
	}
	return min(limit, left) / 2
}

// runSlots is a soft limit on how many interpreters run at once: it decides
// which runs start, and never stops one that did. Runs over the limit wait, live
// ones before background ones, and each kind in the order it came.
type runSlots struct {
	mu         sync.Mutex
	limit      int
	held       int
	live       []chan struct{}
	background []chan struct{}
	// passed counts the live runs started in a row while a background run waited.
	passed int
}

func newRunSlots(limit int) *runSlots { return &runSlots{limit: limit} }

// acquire takes a slot, waiting for one until patience is spent or ctx ends.
func (s *runSlots) acquire(ctx context.Context, patience time.Duration) (*runSlot, bool) {
	s.mu.Lock()
	if s.held < s.limit && len(s.live)+len(s.background) == 0 {
		s.held++
		s.mu.Unlock()
		return &runSlot{slots: s}, true
	}
	queue := &s.live
	if IsBackground(ctx) {
		queue = &s.background
	}
	turn := make(chan struct{})
	*queue = append(*queue, turn)
	s.mu.Unlock()

	timer := time.NewTimer(patience)
	defer timer.Stop()
	select {
	case <-turn:
		return &runSlot{slots: s}, true
	case <-timer.C:
	case <-ctx.Done():
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if at := slices.Index(*queue, turn); at >= 0 {
		*queue = slices.Delete(*queue, at, at+1)
		return nil, false
	}
	// The slot was granted while the wait ended, so it is this run's to use.
	return &runSlot{slots: s}, true
}

// next takes the run whose turn it is off its queue. One must wait.
func (s *runSlots) next() chan struct{} {
	queue := &s.live
	switch {
	case len(s.background) == 0:
		s.passed = 0
	case len(s.live) == 0 || s.passed == livePerBackground:
		queue, s.passed = &s.background, 0
	default:
		s.passed++
	}
	turn := (*queue)[0]
	*queue = (*queue)[1:]
	return turn
}

// giveBack frees one slot and hands it to the run whose turn it is.
func (s *runSlots) giveBack() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.held--
	for s.held < s.limit && len(s.live)+len(s.background) > 0 {
		s.held++
		close(s.next())
	}
}

// takeBack counts a run again without a wait. Its slot may have gone to another
// run meanwhile, so the limit can stay passed until enough runs end.
func (s *runSlots) takeBack() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.held++
}

// runSlot is one run's slot. A run lends it out while it has a connection to
// LangWatch open: the call may start a workflow whose own code needs a slot,
// and the run would otherwise wait for work that waits for the run.
type runSlot struct {
	slots *runSlots
	mu    sync.Mutex
	calls int
	ended bool
}

// lend gives the slot back until the returned call, which takes it again. Only
// the first of several open connections lends, and only the last takes it back.
func (r *runSlot) lend() (done func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls++
	if r.calls == 1 && !r.ended {
		r.slots.giveBack()
	}
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.calls--
		if r.calls == 0 && !r.ended {
			r.slots.takeBack()
		}
	}
}

// end gives the slot back for good, unless it is lent out already.
func (r *runSlot) end() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ended {
		return
	}
	r.ended = true
	if r.calls == 0 {
		r.slots.giveBack()
	}
}
