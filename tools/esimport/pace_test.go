package esimport

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestImportWaitsForAWorkerThatIsBehind(t *testing.T) {
	_, target, options := install(t, 30)
	options.Ahead, options.SettleFor = 6, 5*time.Second
	asked, sentWhileBehind := 0, 0
	target.behind = func() bool {
		asked++
		if asked <= 5 {
			sentWhileBehind = len(target.traces)
		}
		return asked <= 5
	}

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Equal(t, 12, sentWhileBehind, "one page of six past the six it may be ahead")
	assert.Len(t, target.traces, 30)
	assert.Zero(t, summary.Missing)
}

func TestImportStopsWhenTheWorkerStoresNothing(t *testing.T) {
	_, target, options := install(t, 30)
	options.Ahead = 6
	stopped := true
	target.behind = func() bool { return stopped }

	_, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "check that the worker runs")
	assert.Len(t, target.traces, 12)

	stopped = false
	_, err = Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Len(t, target.traces, 30, "the next run goes on where this one stopped")
}

func TestATraceTheWorkerCouldNotStoreHoldsNothingBack(t *testing.T) {
	_, target, options := install(t, 30)
	options.Ahead = 6
	target.lost = "trace-0001"

	_, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "1 traces that were imported are not in LangWatch")
	assert.Len(t, target.traces, 29)
}
