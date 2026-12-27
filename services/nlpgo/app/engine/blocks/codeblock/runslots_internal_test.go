package codeblock

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// mustAcquire takes a slot that is free.
func mustAcquire(t *testing.T, s *runSlots) *runSlot {
	t.Helper()
	slot, ok := s.acquire(t.Context(), 0)
	require.True(t, ok, "a slot must be free")
	return slot
}

// waiter is a run that asked for a slot while none was free.
type waiter struct {
	slot *runSlot
	ok   bool
	done bool
}

// startWaiting asks for a slot and returns once the ask is in the queue. It
// runs in a synctest bubble, whose clock moves only when every run waits.
func startWaiting(ctx context.Context, s *runSlots) *waiter {
	w := &waiter{}
	go func() {
		w.slot, w.ok = s.acquire(ctx, time.Minute)
		w.done = true
	}()
	synctest.Wait()
	return w
}

// @scenario "The turns go round in the order the runs came"
func TestRunSlots_ServesWaitingRunsInOrder(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newRunSlots(1)
		holder := mustAcquire(t, s)
		first := startWaiting(t.Context(), s)
		second := startWaiting(t.Context(), s)

		holder.end()
		synctest.Wait()
		require.True(t, first.ok)
		require.False(t, second.done, "the second must wait for the first")

		first.slot.end()
		synctest.Wait()
		require.True(t, second.ok)
		second.slot.end()
		assert.Zero(t, s.held)
	})
}

// @scenario "A waiting run whose caller goes away leaves the queue"
func TestRunSlots_ACallerThatLeavesGivesUpItsPlace(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newRunSlots(1)
		holder := mustAcquire(t, s)
		ctx, leave := context.WithCancel(t.Context())
		gone := startWaiting(ctx, s)
		next := startWaiting(t.Context(), s)

		leave()
		synctest.Wait()
		require.True(t, gone.done)
		assert.False(t, gone.ok)

		holder.end()
		synctest.Wait()
		require.True(t, next.ok, "the turn must go to the run that still waits")
		assert.Equal(t, 1, s.held)
		assert.Empty(t, s.waiting)
	})
}

func TestRunSlots_AWaitEndsWhenPatienceIsSpent(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newRunSlots(1)
		holder := mustAcquire(t, s)
		start := time.Now()

		_, ok := s.acquire(t.Context(), 3*time.Second)

		assert.False(t, ok)
		assert.Equal(t, 3*time.Second, time.Since(start))
		assert.Empty(t, s.waiting)
		holder.end()
		assert.Zero(t, s.held)
	})
}

// @scenario "A run gives its turn away once, whatever it opens"
func TestRunSlot_SeveralConnectionsLendOnce(t *testing.T) {
	s := newRunSlots(2)
	slot, other := mustAcquire(t, s), mustAcquire(t, s)

	closeFirst, closeSecond := slot.lend(), slot.lend()
	assert.Equal(t, 1, s.held, "two connections give one turn away")
	closeFirst()
	assert.Equal(t, 1, s.held, "one connection is still open")
	closeSecond()
	assert.Equal(t, 2, s.held, "the turn is taken back with the last connection")

	slot.end()
	other.end()
	assert.Zero(t, s.held)
}

// @scenario "A turn taken back counts again, over the limit until runs end"
func TestRunSlot_TakesItsTurnBackWhileTheOtherRunGoesOn(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newRunSlots(1)
		caller := mustAcquire(t, s)
		closeConnection := caller.lend()
		nested := mustAcquire(t, s)
		closeConnection()
		assert.Equal(t, 2, s.held, "both run, so both count")

		next := startWaiting(t.Context(), s)
		nested.end()
		synctest.Wait()
		require.False(t, next.done, "one run is still in progress on a limit of 1")

		caller.end()
		synctest.Wait()
		require.True(t, next.ok)
		assert.Equal(t, 1, s.held)
	})
}

// @scenario "A run that ends with a connection open does not give its turn back twice"
func TestRunSlot_EndsOnceWithAConnectionOpen(t *testing.T) {
	s := newRunSlots(2)
	slot, other := mustAcquire(t, s), mustAcquire(t, s)
	closeConnection := slot.lend()

	slot.end()
	assert.Equal(t, 1, s.held)
	closeConnection()
	slot.end()
	assert.Equal(t, 1, s.held, "the other run is still in progress")

	other.end()
	assert.Zero(t, s.held)
}

// @scenario "A run that fails or times out frees its turn"
func TestExecute_FreesTheSlotAfterAFailureAndATimeout(t *testing.T) {
	hangs := filepath.Join(t.TempDir(), "hangs")
	require.NoError(t, os.WriteFile(hangs, []byte("#!/bin/sh\nexec sleep 60\n"), 0o700)) //nolint:gosec // it has to be executable
	for name, tc := range map[string]struct {
		python string
		limit  time.Duration
	}{
		"failure": {python: "false", limit: time.Minute},
		"timeout": {python: hangs, limit: 100 * time.Millisecond},
	} {
		t.Run(name, func(t *testing.T) {
			e, err := New(Options{Python: tc.python, MaxConcurrentRuns: 1})
			require.NoError(t, err)

			res, err := e.Execute(t.Context(), Request{Timeout: tc.limit})

			require.NoError(t, err)
			require.NotNil(t, res.Error)
			assert.Empty(t, res.Error.NotStarted)
			assert.Equal(t, name == "timeout", res.TimedOut)
			assert.Zero(t, e.slots.held)
		})
	}
}

// @scenario "A run whose caller left while it waited is cancelled, not busy"
func TestExecute_ACallerThatLeftIsCanceled(t *testing.T) {
	e, err := New(Options{Python: "false", MaxConcurrentRuns: 1})
	require.NoError(t, err)
	holder := mustAcquire(t, e.slots)
	ctx, leave := context.WithCancel(t.Context())
	leave()

	res, err := e.Execute(ctx, Request{})

	require.NoError(t, err)
	require.NotNil(t, res.Error)
	assert.Equal(t, NotStartedCanceled, res.Error.NotStarted)
	holder.end()
	assert.Zero(t, e.slots.held)
}

// @scenario "A code run that gets no turn within half its time answers busy"
func TestPatienceOf_IsHalfOfTheSoonerDeadline(t *testing.T) {
	for name, tc := range map[string]struct{ limit, caller, want time.Duration }{
		"the run's own limit":            {limit: 30 * time.Second, caller: 5 * time.Minute, want: 15 * time.Second},
		"the caller's deadline":          {limit: 10 * time.Minute, caller: 5 * time.Minute, want: 150 * time.Second},
		"a caller that names none":       {limit: 10 * time.Minute, want: 150 * time.Second},
		"a caller that has no time left": {limit: 10 * time.Minute, caller: time.Nanosecond, want: 0},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := t.Context()
				if tc.caller > 0 {
					var cancel context.CancelFunc
					ctx, cancel = context.WithTimeout(ctx, tc.caller)
					defer cancel()
				}
				assert.Equal(t, tc.want, patienceOf(ctx, tc.limit))
			})
		})
	}
}

// @scenario "The operator's limit on code runs at once reaches the executor"
func TestMaxRunsFor_CountsAtLeastTwoCPUs(t *testing.T) {
	before := runtime.GOMAXPROCS(1)
	defer runtime.GOMAXPROCS(before)

	assert.Equal(t, 16, maxRunsFor(0))
	assert.Equal(t, 3, maxRunsFor(3))
	runtime.GOMAXPROCS(4)
	assert.Equal(t, 32, maxRunsFor(0))
}
