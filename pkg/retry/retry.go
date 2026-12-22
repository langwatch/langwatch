// Package retry implements a generic fallback/retry engine that walks an
// ordered chain of slots, advancing on retryable failures.
package retry

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

// Reason classifies why an attempt was abandoned.
type Reason string

const (
	ReasonSuccess        Reason = "success"
	ReasonFallback       Reason = "fallback_success"
	ReasonRetryable5xx   Reason = "retryable_5xx"
	ReasonNotFound       Reason = "not_found"
	ReasonRateLimit      Reason = "rate_limit"
	ReasonTimeout        Reason = "timeout"
	ReasonNetwork        Reason = "network"
	ReasonCircuitOpen    Reason = "circuit_open"
	ReasonNonRetryable   Reason = "non_retryable"
	ReasonChainExhausted Reason = "chain_exhausted"
	ReasonContextDone    Reason = "context_done"
	// ReasonNotDialed is a terminal outcome decided before the upstream was
	// contacted — a credential that cannot authenticate, a slot that does not
	// serve the requested model. Like ReasonContextDone it ends the walk and
	// tells the breaker nothing, because nothing was learned about the slot's
	// health. Distinct from ReasonNonRetryable, which means the upstream
	// ANSWERED terminally and so proves the slot alive.
	ReasonNotDialed Reason = "not_dialed"
)

// ErrNoAttempts marks a Walk that ended without a single attempt being made
// (every slot short-circuited by the breaker). Callers must detect it with
// errors.Is and translate it into their own typed "temporarily unavailable"
// error: there is no underlying attempt error to surface, so letting it
// escape as-is would degrade into a generic internal error at the transport.
var ErrNoAttempts = errors.New("no attempts were made")

// Attempt is the operation retried across chain slots. Return (result, nil)
// on success, or (zero, err) on failure. The classify function determines
// whether to retry.
type Attempt[R any] func(ctx context.Context, slotID string) (R, error)

// Classifier maps an error to a Reason. Return ReasonNonRetryable to stop.
type Classifier func(err error) Reason

// BreakerChecker admits a slot (circuit closed or half-open) and records the
// outcome. Admit returns a non-zero probe ticket when it took the half-open
// probe; Release frees that probe only for the matching ticket.
type BreakerChecker interface {
	Admit(id string) (probe uint64, ok bool)
	RecordSuccess(id string)
	RecordFailure(id string, probe uint64)
	Release(id string, probe uint64)
}

// Event describes one attempt in the chain.
type Event struct {
	Slot     int
	SlotID   string
	Reason   Reason
	Duration time.Duration
	Err      error
}

// EventLog holds a pooled slice of events from a Walk call. The struct wrapper
// keeps the *EventLog pointer stable through Get/Put — avoids re-allocating a
// pointer on every Release (which defeats the pool). Call Release when done.
type EventLog struct {
	events []Event
}

// Events returns the recorded events.
func (el *EventLog) Events() []Event {
	if el == nil {
		return nil
	}
	return el.events
}

// Release returns the backing memory to the pool. The EventLog must not be
// used after calling Release.
func (el *EventLog) Release() {
	if el == nil {
		return
	}
	for i := range el.events {
		el.events[i] = Event{}
	}
	el.events = el.events[:0]
	eventsPool.Put(el)
}

var eventsPool = sync.Pool{
	New: func() any {
		return &EventLog{events: make([]Event, 0, 4)}
	},
}

// defaultTriggers is a package-level read-only map so withDefaults() doesn't
// allocate a new map on every Walk call.
var defaultTriggers = map[Reason]bool{
	ReasonRetryable5xx: true,
	ReasonNotFound:     true,
	ReasonRateLimit:    true,
	ReasonTimeout:      true,
	ReasonNetwork:      true,
}

// breakerFailureReasons are the outcomes that indicate the SLOT is unhealthy:
// the upstream did not answer (timeout, network) or answered that it is
// broken (5xx). Only these accumulate toward opening the circuit.
//
// 4xx-class outcomes (rate limit, not found, terminal client errors) are the
// upstream answering normally: deterministic verdicts about THIS request or
// THIS account, not about the slot's health. Counting them used to open the
// circuit during a provider quota outage (every 429 counted as a slot
// failure), after which every request short-circuited into a zero-attempt
// walk and clients saw a generic internal error instead of the provider's
// own 429. A burst of malformed client requests could poison a shared
// credential the same way.
var breakerFailureReasons = map[Reason]bool{
	ReasonRetryable5xx: true,
	ReasonTimeout:      true,
	ReasonNetwork:      true,
}

// recordBreaker reports the attempt outcome to the breaker. Failure reasons
// count toward opening the circuit; any answered-4xx outcome proves the slot
// alive and resets it (which also releases a half-open probe). Aborted
// attempts (caller canceled) say nothing about slot health and record
// nothing, since crediting a success would erase legitimate failure counts.
func recordBreaker(breaker BreakerChecker, slot admission, reason Reason) {
	slotID := slot.id
	if breaker == nil || slotID == "" {
		return
	}
	switch {
	case breakerFailureReasons[reason]:
		breaker.RecordFailure(slotID, slot.probe)
	case reason == ReasonContextDone, reason == ReasonNotDialed:
		// The slot neither answered nor failed to: record nothing, since a
		// success would force an open breaker closed. Only free a half-open
		// probe this attempt held, or the slot stays reserved forever.
		breaker.Release(slotID, slot.probe)
	default:
		breaker.RecordSuccess(slotID)
	}
}

// Options configures the retry engine.
type Options struct {
	Triggers          map[Reason]bool // reasons that trigger retry (default: 5xx, rate_limit, timeout, network)
	MaxAttempts       int             // 0 = walk full chain
	Breaker           BreakerChecker  // optional circuit breaker
	PerAttemptTimeout time.Duration   // 0 = inherit parent ctx
}

func (o *Options) withDefaults() {
	if o.Triggers == nil {
		o.Triggers = defaultTriggers
	}
}

// Walk executes the attempt across the chain. Returns the first successful
// result, an EventLog (call Release when done), or an error if the chain is
// exhausted.
//
// An exhausted chain surfaces the LAST attempt's error: it is the freshest
// upstream verdict, and callers forward it to their own clients (an earlier
// slot's stale failure would misreport what the final candidate said). A walk
// where no attempt ran at all (every slot short-circuited by the breaker)
// returns an error wrapping ErrNoAttempts for the caller to translate.
func Walk[R any](ctx context.Context, opts Options, chain []string, try Attempt[R], classify Classifier) (R, *EventLog, error) {
	var zero R
	opts.withDefaults()

	if len(chain) == 0 {
		chain = []string{""}
	}

	el := eventsPool.Get().(*EventLog)
	var lastErr error
	attempts := 0

	for i, slotID := range chain {
		if err := ctx.Err(); err != nil {
			el.events = append(el.events, Event{Slot: i, SlotID: slotID, Reason: ReasonContextDone, Err: err})
			return zero, el, err
		}
		// The budget is checked before admission, so an exhausted walk never
		// takes a half-open probe it would not use.
		if opts.MaxAttempts > 0 && attempts >= opts.MaxAttempts {
			el.events = append(el.events, Event{Slot: i, SlotID: slotID, Reason: ReasonChainExhausted})
			break
		}
		var probe uint64
		if slotID != "" && opts.Breaker != nil {
			var admitted bool
			if probe, admitted = opts.Breaker.Admit(slotID); !admitted {
				el.events = append(el.events, Event{Slot: i, SlotID: slotID, Reason: ReasonCircuitOpen})
				continue
			}
		}
		attempts++

		start := time.Now()
		slot := admission{id: slotID, probe: probe}
		result, err := runAttempt(ctx, attemptRun[R]{opts: opts, try: try, slot: slot})
		duration := time.Since(start)

		if err == nil {
			reason := ReasonSuccess
			if i > 0 {
				reason = ReasonFallback
			}
			el.events = append(el.events, Event{Slot: i, SlotID: slotID, Reason: reason, Duration: duration})
			if slotID != "" && opts.Breaker != nil {
				opts.Breaker.RecordSuccess(slotID)
			}
			return result, el, nil
		}

		lastErr = err

		reason := ReasonNonRetryable
		if classify != nil {
			reason = classify(err)
		}
		el.events = append(el.events, Event{Slot: i, SlotID: slotID, Reason: reason, Duration: duration, Err: err})

		recordBreaker(opts.Breaker, slot, reason)
		if !opts.Triggers[reason] {
			return zero, el, err
		}
	}

	if lastErr == nil {
		return zero, el, fmt.Errorf("retry chain exhausted: %w", ErrNoAttempts)
	}
	return zero, el, fmt.Errorf("retry chain exhausted: %w", lastErr)
}

// runAttempt runs one attempt under its own timeout. An attempt that panics
// hands its half-open probe back before the panic carries on, so the slot is
// not left reserved with no request behind it.
func runAttempt[R any](ctx context.Context, run attemptRun[R]) (R, error) {
	if run.opts.PerAttemptTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, run.opts.PerAttemptTimeout)
		defer cancel()
	}
	if run.slot.probe != 0 {
		defer func() {
			if p := recover(); p != nil {
				run.opts.Breaker.Release(run.slot.id, run.slot.probe)
				panic(p)
			}
		}()
	}
	return run.try(ctx, run.slot.id)
}

// admission is the slot an attempt was admitted to, with the half-open probe
// ticket it took (0 when it took none).
type admission struct {
	id    string
	probe uint64
}

type attemptRun[R any] struct {
	opts Options
	try  Attempt[R]
	slot admission
}
