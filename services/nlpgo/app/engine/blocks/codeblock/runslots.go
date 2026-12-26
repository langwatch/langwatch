package codeblock

import (
	"context"
	"runtime"
	"slices"
	"sync"
	"time"
)

// runsPerCPU is the default limit on runs at once. Several per CPU, because a
// block that waits on the network holds its slot and uses no CPU meanwhile.
const runsPerCPU = 8

// maxRunsFor is the limit an operator configured, or the default from the CPUs
// the process may use. A non-positive number means none was configured.
func maxRunsFor(configured int) int {
	if configured > 0 {
		return configured
	}
	return runsPerCPU * runtime.GOMAXPROCS(0)
}

// patienceOf is how long a run waits for a slot: half of what its deadline
// leaves, which can be the caller's own when that is sooner than the run's.
func patienceOf(ctx context.Context) time.Duration {
	deadline, ok := ctx.Deadline()
	if !ok {
		return 0
	}
	return time.Until(deadline) / 2
}

// runSlots bounds how many interpreters run at once. Runs over the limit wait
// in the order they came.
type runSlots struct {
	mu      sync.Mutex
	limit   int
	held    int
	waiting []chan struct{}
}

func newRunSlots(limit int) *runSlots { return &runSlots{limit: limit} }

// acquire takes a slot, waiting for one until patience is spent or ctx ends.
func (s *runSlots) acquire(ctx context.Context, patience time.Duration) (*runSlot, bool) {
	s.mu.Lock()
	if s.held < s.limit && len(s.waiting) == 0 {
		s.held++
		s.mu.Unlock()
		return &runSlot{slots: s}, true
	}
	turn := make(chan struct{})
	s.waiting = append(s.waiting, turn)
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
	if at := slices.Index(s.waiting, turn); at >= 0 {
		s.waiting = slices.Delete(s.waiting, at, at+1)
		return nil, false
	}
	// The slot was granted while the wait ended, so it is this run's to use.
	return &runSlot{slots: s}, true
}

// giveBack frees one slot and hands it to the run that has waited longest.
func (s *runSlots) giveBack() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.held--
	for s.held < s.limit && len(s.waiting) > 0 {
		s.held++
		close(s.waiting[0])
		s.waiting = s.waiting[1:]
	}
}

// takeBack counts a run again without a wait, so the limit can be passed until
// other runs end.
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
