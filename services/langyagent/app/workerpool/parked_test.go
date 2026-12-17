package workerpool

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/langyagent/domain"
)

// slowRevoker answers after a delay and records whether its context was still
// live when it did, which is what a real HTTP revoke needs.
type slowRevoker struct {
	mu      sync.Mutex
	revoked []string
	ctxErrs []error
}

func (r *slowRevoker) Revoke(ctx context.Context, _ string, _ string, apiKeyID string) error {
	time.Sleep(50 * time.Millisecond)
	r.mu.Lock()
	defer r.mu.Unlock()
	r.revoked = append(r.revoked, apiKeyID)
	r.ctxErrs = append(r.ctxErrs, ctx.Err())
	return ctx.Err()
}

func (r *slowRevoker) snapshot() ([]string, []error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.revoked...), append([]error(nil), r.ctxErrs...)
}

func newParkingPool(maxWorkers int, rev CredentialRevoker) *Pool {
	p := newTestPool(maxWorkers)
	ctx, cancel := context.WithCancel(context.Background())
	p.baseCtx, p.baseCancel = ctx, cancel
	p.revoker = rev
	return p
}

// park retires a registered worker the way an over-age acquire does while its
// final is still being delivered.
func park(p *Pool, w *Worker) {
	withLocked(p, func() { p.parked[w] = struct{}{} })
	p.retireAfterDelivery(w, "max worker age reached")
}

// A worker parked until its final lands still runs, so it takes a slot.
func TestPool_ParkedWorkerCountsTowardCapacity(t *testing.T) {
	p := newParkingPool(1, nil)
	w := &Worker{conversationID: "conv-old", apiKeyID: "key-old"}
	unpin := w.PinForDelivery()
	park(p, w)

	active, capacity := p.Status()
	assert.Equal(t, 1, active, "a parked worker is still running")
	assert.Equal(t, 1, capacity)

	_, err := p.Acquire(context.Background(), "conv-other", "turn-1", spawnableCreds())
	require.Error(t, err)
	require.ErrorIs(t, err, domain.ErrMaxWorkers,
		"a full pool counting its parked worker refuses the spawn, got: %v", err)

	unpin()
	active, _ = p.Status()
	assert.Equal(t, 0, active, "the slot frees once the final lands and the worker is torn down")
}

// Shutdown tears down a worker parked on its final, and waits for its key's
// revoke instead of canceling it.
func TestPool_ShutdownTearsDownParkedWorkerAndRevokesItsKey(t *testing.T) {
	rev := &slowRevoker{}
	p := newParkingPool(4, rev)
	w := &Worker{conversationID: "conv-old", apiKeyID: "key-old", projectID: "project-1"}
	unpin := w.PinForDelivery()
	park(p, w)

	p.Shutdown()

	revoked, ctxErrs := rev.snapshot()
	assert.Equal(t, []string{"key-old"}, revoked, "Shutdown must revoke the parked worker's key")
	assert.Equal(t, []error{nil}, ctxErrs, "the revoke ran before the pool context was cancelled")
	active, _ := p.Status()
	assert.Equal(t, 0, active)

	unpin()
	revoked, _ = rev.snapshot()
	assert.Len(t, revoked, 1, "a final landing after Shutdown tears nothing down twice")
}
