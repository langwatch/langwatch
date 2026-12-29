package esimport

import (
	"bytes"
	"context"
	"strings"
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

	var screen bytes.Buffer

	summary, err := Run(t.Context(), options, &screen)

	require.NoError(t, err)
	assert.Equal(t, 1, strings.Count(screen.String(), "waiting for the workers, 12 traces are on their way"))
	assert.Equal(t, 12, sentWhileBehind, "one page of six past the six it may be ahead")
	assert.Len(t, target.traces, 30)
	assert.Zero(t, summary.Missing)
}

func TestATraceThatStartsFarFromItsDateInTheIndexIsFoundWithoutAWait(t *testing.T) {
	source, _, options := install(t, 4)
	options.SettleFor = time.Hour
	first := &source.traces[0]
	first.source = documentV2(first.id, time.UnixMilli(first.startedAt).AddDate(0, 0, -30))

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()

	summary, err := Run(ctx, options, t.Output())

	require.NoError(t, err)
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

	require.ErrorContains(t, err, "1 traces are not in LangWatch")
	assert.Len(t, target.traces, 29)
}

// @scenario "Each page of a check gets the time to settle"
func TestALaterPageGetsTheTimeToSettle(t *testing.T) {
	source, target, options := install(t, 1)
	_, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	options.SettleFor = time.Hour
	importer, err := open(t.Context(), options, t.Output())
	require.NoError(t, err)
	now := time.Now()
	importer.now = func() time.Time { return now }
	check := audit{importer: importer, months: map[string]*MonthCount{}}
	trace := sourceTrace{id: source.traces[0].id, startedAt: source.traces[0].startedAt}
	require.NoError(t, check.page(t.Context(), check.expected([]sourceTrace{trace})))

	now = now.Add(2 * time.Hour)
	asked := 0
	target.behind = func() bool { asked++; return asked <= 4 }
	check.last = ""
	require.NoError(t, check.page(t.Context(), check.expected([]sourceTrace{trace})))

	assert.Empty(t, importer.summary.MissingFile)
	assert.Equal(t, 5, asked)
}
