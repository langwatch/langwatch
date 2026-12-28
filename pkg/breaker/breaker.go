// Package breaker implements a sliding-window circuit breaker keyed by slot ID.
//
// Three states: closed → open → half-open → closed.
// State transitions happen lazily on the next request (no background goroutine).
package breaker

import (
	"sync"
	"time"
)

// State represents the breaker's current mode.
type State int

const (
	Closed   State = iota // requests pass; failures counted
	Open                  // requests short-circuited
	HalfOpen              // single probe allowed
)

// Options tunes the breaker. Zero values use sensible defaults.
type Options struct {
	Window       time.Duration    // failure counting window (default 30s)
	Threshold    int              // failures before opening (default 10)
	OpenDuration time.Duration    // time in open state before probing (default 60s)
	Clock        func() time.Time // injectable clock for testing
}

func (o *Options) withDefaults() {
	if o.Window == 0 {
		o.Window = 30 * time.Second
	}
	if o.Threshold == 0 {
		o.Threshold = 10
	}
	if o.OpenDuration == 0 {
		o.OpenDuration = 60 * time.Second
	}
	if o.Clock == nil {
		o.Clock = time.Now
	}
}

// Registry owns a concurrent map of breakers keyed by slot ID.
type Registry struct {
	opts    Options
	mu      sync.RWMutex
	entries map[string]*slot
}

// NewRegistry creates a breaker registry.
func NewRegistry(opts Options) *Registry {
	opts.withDefaults()
	return &Registry{opts: opts, entries: make(map[string]*slot)}
}

// Admit reports whether a request to the given slot may proceed. When it
// takes the half-open probe it also returns that probe's ticket, the only key
// Release accepts; every other admission returns ticket 0.
func (r *Registry) Admit(id string) (probe uint64, ok bool) {
	s := r.getSlot(id)
	s.mu.Lock()
	defer s.mu.Unlock()

	now := r.opts.Clock()
	switch s.state {
	case Open:
		if now.After(s.openedAt.Add(r.opts.OpenDuration)) {
			s.state = HalfOpen
			return s.takeProbe(), true
		}
		return 0, false
	case HalfOpen:
		if s.probe != 0 {
			return 0, false
		}
		return s.takeProbe(), true
	default:
		return 0, true
	}
}

// RecordSuccess marks a successful attempt. Resets the breaker to closed.
func (r *Registry) RecordSuccess(id string) {
	s := r.getSlot(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state = Closed
	s.failures = s.failures[:0]
	s.probe = 0
}

// Release frees the half-open probe the given ticket took, when its attempt
// never reached the slot, so a later request can probe it. A stale or zero
// ticket frees nothing; state and failure window stay as they were.
func (r *Registry) Release(id string, probe uint64) {
	if probe == 0 {
		return
	}
	s := r.getSlot(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.probe == probe {
		s.probe = 0
	}
}

// RecordFailure marks a failed attempt, made under the given probe ticket (0
// when it took none). Opens the breaker if the threshold is reached. While a
// half-open probe is live, only that probe's own failure reopens the slot; a
// stale request's failure only counts in the window.
func (r *Registry) RecordFailure(id string, probe uint64) {
	s := r.getSlot(id)
	s.mu.Lock()
	defer s.mu.Unlock()

	now := r.opts.Clock()
	cutoff := now.Add(-r.opts.Window)

	pruned := s.failures[:0]
	for _, t := range s.failures {
		if t.After(cutoff) {
			pruned = append(pruned, t)
		}
	}
	pruned = append(pruned, now)
	s.failures = pruned
	if s.state == HalfOpen && s.probe != 0 && s.probe != probe {
		return
	}
	s.probe = 0

	if s.state == HalfOpen {
		s.state = Open
		s.openedAt = now
		return
	}
	if len(pruned) >= r.opts.Threshold {
		s.state = Open
		s.openedAt = now
	}
}

// State returns the current state of a slot.
func (r *Registry) State(id string) State {
	s := r.getSlot(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state == Open && r.opts.Clock().After(s.openedAt.Add(r.opts.OpenDuration)) {
		return HalfOpen
	}
	return s.state
}

func (r *Registry) getSlot(id string) *slot {
	r.mu.RLock()
	s, ok := r.entries[id]
	r.mu.RUnlock()
	if ok {
		return s
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if s, ok = r.entries[id]; ok {
		return s
	}
	s = &slot{}
	r.entries[id] = s
	return s
}

type slot struct {
	mu       sync.Mutex
	state    State
	failures []time.Time
	openedAt time.Time
	probe    uint64 // ticket of the half-open probe in flight, 0 when none
	tickets  uint64 // last ticket handed out, so tickets never repeat
}

func (s *slot) takeProbe() uint64 {
	s.tickets++
	s.probe = s.tickets
	return s.probe
}
