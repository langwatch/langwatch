package cell

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

// @scenario "A cell waits out a roster entry that is no longer written"
func TestLeftEntryWaitIsWhatIsLeftOfTheStaleBound(t *testing.T) {
	for silent, want := range map[int64]time.Duration{-1: 0, 90: 510 * time.Second, 600: 0, 4000: 0} {
		if got := leftEntryWait(silent); got != want {
			t.Errorf("last written %d s ago: waits %s, want %s", silent, got, want)
		}
	}
}

// @scenario "A cell waits out a roster entry that is no longer written"
func TestSettlementWaitsOutSilentRosterEntry(t *testing.T) {
	const bound = 30 * time.Second
	initialFailure := errors.New("settle bound elapsed")
	retryFailure := errors.New("extended bound elapsed")
	lookupFailure := errors.New("roster unavailable")
	for _, tc := range []struct {
		name                                 string
		age                                  int64
		ageErr, firstErr, secondErr, wantErr error
		wantWaits                            []time.Duration
		wantNote                             string
		wantLookup                           bool
	}{
		{name: "silent entry", age: 90, firstErr: initialFailure, wantWaits: []time.Duration{bound, 540 * time.Second}, wantNote: "last written 90 s earlier", wantLookup: true},
		{name: "extended wait fails", age: 90, firstErr: initialFailure, secondErr: retryFailure, wantErr: retryFailure, wantWaits: []time.Duration{bound, 540 * time.Second}, wantNote: "last written 90 s earlier", wantLookup: true},
		{name: "no entry", age: -1, firstErr: initialFailure, wantErr: initialFailure, wantWaits: []time.Duration{bound}, wantLookup: true},
		{name: "already stale", age: 600, firstErr: initialFailure, wantErr: initialFailure, wantWaits: []time.Duration{bound}, wantLookup: true},
		{name: "lookup failure", ageErr: lookupFailure, firstErr: initialFailure, wantErr: initialFailure, wantWaits: []time.Duration{bound}, wantNote: "roster unavailable", wantLookup: true},
		{name: "settled on first wait", wantWaits: []time.Duration{bound}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cell := &run{options: Options{SettleWithin: bound}, report: &Report{}}
			var waits []time.Duration
			var lookedUp bool
			ctx := context.Background()
			settled := func() bool {
				if len(waits) <= 1 {
					return tc.firstErr == nil
				}
				return tc.secondErr == nil
			}
			err := cell.waitForSettlement(ctx, settled, func(context.Context) (int64, error) {
				lookedUp = true
				return tc.age, tc.ageErr
			}, func(_ context.Context, within time.Duration, done func() bool) error {
				waits = append(waits, within)
				if len(waits) == 1 {
					if done() != (tc.firstErr == nil) {
						t.Fatal("initial settlement predicate changed")
					}
					return tc.firstErr
				}
				if done() != (tc.secondErr == nil) {
					t.Fatal("extended settlement predicate changed")
				}
				return tc.secondErr
			})
			if !errors.Is(err, tc.wantErr) {
				t.Errorf("settlement result = %v, want %v", err, tc.wantErr)
			}
			if !slices.Equal(waits, tc.wantWaits) {
				t.Errorf("settlement waits = %v, want %v", waits, tc.wantWaits)
			}
			if lookedUp != tc.wantLookup {
				t.Errorf("roster lookup = %t, want %t", lookedUp, tc.wantLookup)
			}
			if tc.wantNote == "" {
				if len(cell.report.Notes) != 0 {
					t.Errorf("unexpected notes: %v", cell.report.Notes)
				}
			} else if len(cell.report.Notes) != 1 || !strings.Contains(cell.report.Notes[0], tc.wantNote) {
				t.Errorf("report notes = %v, want one containing %q", cell.report.Notes, tc.wantNote)
			}
		})
	}
}

func TestSettlementDoesNotExtendCanceledWait(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	cell := &run{options: Options{SettleWithin: time.Second}, report: &Report{}}
	err := cell.waitForSettlement(ctx, func() bool { return false }, func(context.Context) (int64, error) {
		t.Fatal("canceled settlement must not look up the roster")
		return 0, nil
	}, waitFor)
	if !errors.Is(err, context.Canceled) || len(cell.report.Notes) != 0 {
		t.Errorf("canceled settlement = %v, notes %v", err, cell.report.Notes)
	}
}
