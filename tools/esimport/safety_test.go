package esimport

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// sentBy counts how often each trace is sent, and stops the run after so many.
func sentBy(target *fakeLangWatch, limit int, stop func()) map[string]int {
	sent := map[string]int{}
	target.answer = func(trace object) result {
		sent[textOf(trace["trace_id"])]++
		if len(sent) == limit {
			stop()
		}
		return result{Status: statusImported}
	}
	return sent
}

func assertOnce(t *testing.T, sent map[string]int, count int) {
	t.Helper()
	assert.Len(t, sent, count)
	for id, times := range sent {
		assert.Equal(t, 1, times, id)
	}
}

func TestAnAnswerWithoutAShardIsAskedAgain(t *testing.T) {
	source, target, options := install(t, 20)
	source.broken = 2

	_, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Len(t, target.traces, 20)

	source.broken = 1000
	options.Checkpoint += ".second"
	_, err = Run(t.Context(), options, t.Output())
	require.ErrorContains(t, err, "1 shards failed")
}

func TestAnOutageLeavesNoTraceOut(t *testing.T) {
	source, target, options := install(t, 6)
	// Long enough to come down to a page of one document that does not load at first.
	source.broken = 3*pageTries + attempts

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Len(t, target.traces, 6)
	assert.Empty(t, summary.RejectedFile)
}

func TestAHalvedPageGrowsBack(t *testing.T) {
	source, _, options := install(t, 60)
	source.broken = pageTries

	_, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Equal(t, []int{3, 3, 3, 3, 6}, source.sizes[:5])
	assert.Equal(t, 6, source.sizes[len(source.sizes)-1])
}

func TestResumeWithOneEndOfTheRange(t *testing.T) {
	_, target, options := install(t, 20)
	ctx, stop := context.WithCancel(t.Context())
	options.From, options.given = options.To.AddDate(-1, 0, 0), bounds{from: true}
	// One request at a time: a second one could still be on its way when the next run asks.
	options.Batch, options.Concurrency = 6, 1
	sent := sentBy(target, 8, stop)
	_, err := Run(ctx, options, t.Output())
	require.ErrorIs(t, err, context.Canceled)

	// The end was not named, so it is the time of the first run, however late the next one is.
	options.To = options.To.Add(time.Hour)
	_, err = Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assertOnce(t, sent, 20)
}

func TestResumeWithASmallerPage(t *testing.T) {
	_, target, options := install(t, 20)
	ctx, stop := context.WithCancel(t.Context())
	options.Batch, options.Concurrency = 10, 1
	sent := sentBy(target, 8, stop)
	_, err := Run(ctx, options, t.Output())
	require.ErrorIs(t, err, context.Canceled)

	options.Batch = 1
	_, err = Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assertOnce(t, sent, 20)
}

func TestSkipExistingSendsATraceThatIsNotWhole(t *testing.T) {
	source, target, options := install(t, 4)
	for _, trace := range source.traces {
		decoded, err := decodeJSON([]byte(trace.source))
		require.NoError(t, err)
		entry, err := prepare(objectOf(decoded), false)
		require.NoError(t, err)
		sent, err := decodeJSON(entry.encoded)
		require.NoError(t, err)
		target.traces[trace.id] = objectOf(sent)
	}
	partial := object{}
	for key, value := range target.traces["trace-0002"] {
		partial[key] = value
	}
	partial["evaluations"] = []any{}
	target.traces["trace-0002"] = partial
	target.elsewhere = map[string]object{"trace-0003": target.traces["trace-0003"]}
	delete(target.traces, "trace-0003")
	options.SkipExisting = true
	sent := sentBy(target, 0, func() {})

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Equal(t, map[string]int{"trace-0002": 1, "trace-0003": 1}, sent,
		"one lacks its evaluation, the other is in another project of the key")
	summary.total()
	assert.Equal(t, 2, summary.AlreadyThere)
}

func TestLimitStopsAtTheTraceAndGoesOnFromThere(t *testing.T) {
	_, target, options := install(t, 10)
	options.Limit = 4
	sent := sentBy(target, 0, func() {})
	_, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Len(t, target.traces, 4)

	options.Limit = 0
	_, err = Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assertOnce(t, sent, 10)
}

func TestCheckNeedsAnImport(t *testing.T) {
	_, _, options := install(t, 3)
	options.CheckOnly = true

	_, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "holds no import to check")
}

func TestCheckIsNotMisledByOtherTraces(t *testing.T) {
	source, target, options := install(t, 3)
	target.answer = func(trace object) result {
		if trace["trace_id"] == "trace-0001" {
			return result{Status: statusRejected, Error: "not storable"}
		}
		return result{Status: statusImported}
	}
	_, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err, "a rejected trace is listed, it is not missing")

	lost := target.traces["trace-0000"]
	delete(target.traces, "trace-0000")
	for _, other := range []string{"live-1", "live-2"} {
		target.traces[other] = object{"trace_id": other, "spans": lost["spans"]}
	}
	// The same trace in a second index, with another start.
	copied := source.traces[2]
	copied.startedAt++
	source.traces = append(source.traces, copied)
	options.CheckOnly = true
	summary, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "1 traces are not in LangWatch")
	missing, err := os.ReadFile(summary.MissingFile)
	require.NoError(t, err)
	assert.Equal(t, "trace-0000\n", string(missing))
}

func TestTracesWithoutAStartAreCounted(t *testing.T) {
	source, _, options := install(t, 3)
	source.timeless = []stored{{id: "trace-no-time"}}

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Equal(t, 1, summary.Outside)
}

// @scenario "A check of an unfinished import is no go-ahead"
func TestCheckOfAnUnfinishedImportFails(t *testing.T) {
	_, target, options := install(t, 10)
	options.Limit = 4
	_, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)

	options.Limit, options.CheckOnly = 0, true
	summary, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "the import is not finished")
	assert.Zero(t, summary.Missing)
	var printed bytes.Buffer
	require.NoError(t, summary.Print(&printed, true))
	assert.Contains(t, printed.String(), `"finished": false`)
	printed.Reset()
	require.NoError(t, summary.Print(&printed, false))
	assert.Contains(t, printed.String(), "the import is not finished")

	delete(target.traces, "trace-0002")
	summary, err = Run(t.Context(), options, t.Output())
	require.ErrorContains(t, err, "the import is not finished")
	require.ErrorContains(t, err, "1 traces are not in LangWatch")
	assert.Equal(t, 1, summary.Missing, "what was sent is checked all the same")

	options.CheckOnly = false
	_, err = Run(t.Context(), options, t.Output())
	require.ErrorContains(t, err, "1 traces are not in LangWatch")
	options.CheckOnly = true
	summary, err = Run(t.Context(), options, t.Output())
	require.Error(t, err)
	require.NotContains(t, err.Error(), "not finished")
	summary.total()
	assert.True(t, summary.Finished)
}

// @scenario "A checkpoint belongs to one pair of addresses"
func TestACheckpointIsOfOnePairOfAddresses(t *testing.T) {
	_, _, options := install(t, 3)
	options.ElasticURL = strings.Replace(options.ElasticURL, "http://", "http://reader:secret-word@", 1)
	_, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	stored, err := os.ReadFile(options.Checkpoint)
	require.NoError(t, err)
	assert.NotContains(t, string(stored), "secret-word")

	source, target, other := install(t, 3)
	for name, change := range map[string]func(*Options){
		"another LangWatch":     func(o *Options) { o.LangWatchURL = other.LangWatchURL },
		"another Elasticsearch": func(o *Options) { o.ElasticURL = other.ElasticURL },
	} {
		t.Run(name, func(t *testing.T) {
			changed := options
			change(&changed)
			_, err := Run(t.Context(), changed, t.Output())
			require.ErrorContains(t, err, "is of another import")
			require.ErrorContains(t, err, "-checkpoint")
		})
	}
	assert.Len(t, source.traces, 3)
	assert.Empty(t, target.traces)
	assert.NotEqual(t, addressOf("https://host/tenant%2Fone"), addressOf("https://host/tenant/one"))
	assert.Equal(t, addressOf("https://host/tenant"), addressOf("https://Host/tenant/"))
}

// @scenario "The command follows no redirect"
func TestNoRedirectIsFollowed(t *testing.T) {
	followed := 0
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { followed++ }))
	t.Cleanup(elsewhere.Close)
	moved := httptest.NewServer(http.RedirectHandler(elsewhere.URL, http.StatusTemporaryRedirect))
	t.Cleanup(moved.Close)

	for name, change := range map[string]func(*Options){
		"LangWatch":     func(o *Options) { o.LangWatchURL = moved.URL },
		"Elasticsearch": func(o *Options) { o.ElasticURL = moved.URL },
	} {
		t.Run(name, func(t *testing.T) {
			_, _, options := install(t, 3)
			change(&options)
			_, err := Run(t.Context(), options, t.Output())
			require.ErrorContains(t, err, "redirects to "+elsewhere.URL)
		})
	}
	assert.Zero(t, followed)
}
