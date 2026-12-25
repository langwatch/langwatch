package cell

import (
	"testing"
	"time"
)

// @scenario "A cell waits out the roster entry a stopped process left behind"
func TestLeftEntryWaitIsWhatIsLeftOfTheStaleBound(t *testing.T) {
	for silent, want := range map[int64]time.Duration{-1: 0, 90: 510 * time.Second, 600: 0, 4000: 0} {
		if got := leftEntryWait(silent); got != want {
			t.Errorf("last written %d s ago: waits %s, want %s", silent, got, want)
		}
	}
}
