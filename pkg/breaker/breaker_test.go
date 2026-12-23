package breaker

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func allow(r *Registry, id string) bool {
	_, ok := r.Admit(id)
	return ok
}

func testOpts(clock func() time.Time) Options {
	return Options{
		Threshold:    3,
		Window:       10 * time.Second,
		OpenDuration: 5 * time.Second,
		Clock:        clock,
	}
}

func TestAllow_ClosedState(t *testing.T) {
	now := time.Now()
	r := NewRegistry(testOpts(func() time.Time { return now }))

	assert.True(t, allow(r, "slot-a"), "new slot should allow requests (closed state)")
}

func TestRecordFailure_OpensAfterThreshold(t *testing.T) {
	now := time.Now()
	r := NewRegistry(testOpts(func() time.Time { return now }))

	for i := 0; i < 3; i++ {
		r.RecordFailure("slot-a", 0)
	}

	assert.False(t, allow(r, "slot-a"), "breaker should be open after 3 failures")
	assert.Equal(t, Open, r.State("slot-a"))
}

func TestAllow_OpensToHalfOpenAfterDuration(t *testing.T) {
	now := time.Now()
	r := NewRegistry(testOpts(func() time.Time { return now }))

	// Trip the breaker.
	for i := 0; i < 3; i++ {
		r.RecordFailure("slot-a", 0)
	}
	require.False(t, allow(r, "slot-a"))

	// Advance past the open duration.
	now = now.Add(6 * time.Second)

	assert.True(t, allow(r, "slot-a"), "should allow one probe request in half-open")
	// Second probe while in-flight should be rejected.
	assert.False(t, allow(r, "slot-a"), "should reject second probe in half-open")
}

func TestRecordSuccess_ResetsToClosedFromHalfOpen(t *testing.T) {
	now := time.Now()
	r := NewRegistry(testOpts(func() time.Time { return now }))

	for i := 0; i < 3; i++ {
		r.RecordFailure("slot-a", 0)
	}

	now = now.Add(6 * time.Second)
	require.True(t, allow(r, "slot-a")) // half-open probe

	r.RecordSuccess("slot-a")

	assert.Equal(t, Closed, r.State("slot-a"))
	assert.True(t, allow(r, "slot-a"), "should allow all requests after reset to closed")
}

func TestRecordFailure_HalfOpenReopens(t *testing.T) {
	now := time.Now()
	r := NewRegistry(testOpts(func() time.Time { return now }))

	for i := 0; i < 3; i++ {
		r.RecordFailure("slot-a", 0)
	}

	now = now.Add(6 * time.Second)
	probe, ok := r.Admit("slot-a") // half-open probe
	require.True(t, ok)

	r.RecordFailure("slot-a", probe)

	assert.Equal(t, Open, r.State("slot-a"))
	assert.False(t, allow(r, "slot-a"), "should be open again after half-open failure")
}

func TestState_ReportsCorrectly(t *testing.T) {
	tests := []struct {
		name  string
		setup func(r *Registry, advance func(d time.Duration))
		want  State
	}{
		{
			name:  "new slot is closed",
			setup: func(_ *Registry, _ func(time.Duration)) {},
			want:  Closed,
		},
		{
			name: "open after threshold failures",
			setup: func(r *Registry, _ func(time.Duration)) {
				for i := 0; i < 3; i++ {
					r.RecordFailure("slot-a", 0)
				}
			},
			want: Open,
		},
		{
			name: "half-open after open duration expires",
			setup: func(r *Registry, advance func(time.Duration)) {
				for i := 0; i < 3; i++ {
					r.RecordFailure("slot-a", 0)
				}
				advance(6 * time.Second)
			},
			want: HalfOpen,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now()
			r := NewRegistry(testOpts(func() time.Time { return now }))
			tc.setup(r, func(d time.Duration) { now = now.Add(d) })
			assert.Equal(t, tc.want, r.State("slot-a"))
		})
	}
}

func TestRelease_FreesTheHalfOpenProbeWithoutClosing(t *testing.T) {
	now := time.Now()
	r := NewRegistry(testOpts(func() time.Time { return now }))

	for i := 0; i < 3; i++ {
		r.RecordFailure("slot-a", 0)
	}

	now = now.Add(6 * time.Second)
	probe, ok := r.Admit("slot-a")
	require.True(t, ok)
	require.NotZero(t, probe, "the half-open admission carries a ticket")
	require.False(t, allow(r, "slot-a"), "probe held")

	r.Release("slot-a", probe)

	assert.Equal(t, HalfOpen, r.State("slot-a"), "a released probe neither closes nor reopens the circuit")
	assert.True(t, allow(r, "slot-a"), "a later request can take the probe")
	assert.False(t, allow(r, "slot-a"), "and only one at a time")
}

// A request admitted while the circuit was closed holds no ticket, so when it
// ends without reaching the slot it cannot free a probe a later request took.
func TestRelease_AStaleTicketCannotFreeAnotherRequestsProbe(t *testing.T) {
	now := time.Now()
	r := NewRegistry(testOpts(func() time.Time { return now }))

	staleProbe, ok := r.Admit("slot-a") // request A, admitted while closed
	require.True(t, ok)
	require.Zero(t, staleProbe)
	for i := 0; i < 3; i++ {
		r.RecordFailure("slot-a", 0)
	}
	now = now.Add(6 * time.Second)
	probeB, ok := r.Admit("slot-a") // request B takes the probe
	require.True(t, ok)

	r.Release("slot-a", staleProbe) // A abandons

	assert.False(t, allow(r, "slot-a"), "B still holds the only probe")

	// A ticket from an earlier half-open round is just as stale.
	r.RecordFailure("slot-a", probeB)
	now = now.Add(6 * time.Second)
	probeD, ok := r.Admit("slot-a")
	require.True(t, ok)
	r.Release("slot-a", probeB)
	assert.False(t, allow(r, "slot-a"), "an old round's ticket frees nothing")
	r.Release("slot-a", probeD)
	assert.True(t, allow(r, "slot-a"), "the owner's ticket frees the probe")
}

// A request admitted while the circuit was closed that fails after another
// request took the half-open probe must neither free that probe nor reopen
// the slot under it; the probe's own outcome decides.
func TestRecordFailure_AStaleFailureLeavesTheLiveProbeAlone(t *testing.T) {
	now := time.Now()
	r := NewRegistry(testOpts(func() time.Time { return now }))

	for i := 0; i < 3; i++ {
		r.RecordFailure("slot-a", 0)
	}
	now = now.Add(6 * time.Second)
	probeB, ok := r.Admit("slot-a")
	require.True(t, ok)

	r.RecordFailure("slot-a", 0) // stale request A fails

	assert.Equal(t, HalfOpen, r.State("slot-a"), "a stale failure does not reopen the slot under a live probe")
	now = now.Add(6 * time.Second)
	assert.False(t, allow(r, "slot-a"), "B still holds the only probe, however long it runs")

	r.RecordFailure("slot-a", probeB)
	assert.Equal(t, Open, r.State("slot-a"), "the probe's own failure reopens the slot")
}
