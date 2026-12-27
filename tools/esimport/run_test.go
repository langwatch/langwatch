package esimport

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRunImportsAndCountsEveryTrace(t *testing.T) {
	_, target, options := install(t, 20)

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Len(t, target.traces, 20)
	var out bytes.Buffer
	require.NoError(t, summary.Print(&out, true))
	var printed Summary
	require.NoError(t, json.Unmarshal(out.Bytes(), &printed))
	assert.Equal(t, 20, printed.Imported)
	assert.Equal(t, 20, printed.Uncounted)
	assert.Equal(t, 10, printed.SkippedEvaluations)
	assert.True(t, printed.Checked)
	assert.Zero(t, printed.Missing)

	require.NoError(t, summary.Print(&out, false))
	assert.Contains(t, out.String(), "traces imported")

	requests := target.requests
	again, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	again.total()
	assert.Equal(t, requests, target.requests, "a finished import sends nothing again")
	assert.Equal(t, 20, again.Imported)
}

func TestRunDryRunSendsNothing(t *testing.T) {
	_, target, options := install(t, 7)
	options.DryRun = true

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	summary.total()
	assert.Equal(t, 7, summary.Imported)
	assert.Zero(t, target.requests)
	assert.NoFileExists(t, options.Checkpoint)
}

func TestRunRefusesBeforeSending(t *testing.T) {
	cases := map[string]struct {
		change func(*fakeElastic, *fakeLangWatch, *Options)
		want   string
	}{
		"the import is switched off": {
			func(_ *fakeElastic, target *fakeLangWatch, _ *Options) { target.disabled = true },
			"LANGWATCH_TRACE_IMPORT_ENABLED=true",
		},
		"the project deletes traces sooner": {
			func(_ *fakeElastic, target *fakeLangWatch, _ *Options) { target.settings.RetentionDays = 49 },
			"Settings > Data Retention",
		},
		"a trace is too old": {
			func(_ *fakeElastic, target *fakeLangWatch, _ *Options) { target.settings.MaxPastDays = 30 },
			"start later with -from",
		},
		"the project id is another": {
			func(_ *fakeElastic, _ *fakeLangWatch, options *Options) { options.ElasticProject = "" },
			"-es-project",
		},
		"the key may not read traces": {
			func(_ *fakeElastic, target *fakeLangWatch, _ *Options) { target.writeOnly = true },
			"LANGWATCH_API_KEY may not read traces",
		},
		"the key is wrong": {
			func(_ *fakeElastic, _ *fakeLangWatch, options *Options) { options.LangWatchKey = "other" },
			"LANGWATCH_API_KEY may not write",
		},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			source, target, options := install(t, 3)
			c.change(source, target, &options)

			_, err := Run(t.Context(), options, t.Output())

			require.ErrorContains(t, err, c.want)
			assert.Zero(t, target.requests)
		})
	}
}

func TestRunResumesWithoutSendingATraceTwice(t *testing.T) {
	_, target, options := install(t, 20)
	ctx, stop := context.WithCancel(t.Context())
	seen := map[string]int{}
	target.answer = func(trace object) result {
		seen[textOf(trace["trace_id"])]++
		if len(seen) == 8 {
			stop()
		}
		return result{Status: statusImported}
	}

	_, err := Run(ctx, options, t.Output())
	require.ErrorIs(t, err, context.Canceled)
	require.EqualError(t, err, "stopped: run the same command again, it goes on from here")
	require.Less(t, target.held(), 20)
	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	summary.total()
	assert.Equal(t, 20, summary.Imported+summary.AlreadyThere)
	for id, times := range seen {
		assert.Equal(t, 1, times, id)
	}
}

func TestDryRunNamesATraceTooLargeAfterManyOthers(t *testing.T) {
	source, target, options := install(t, 40)
	options.DryRun = true
	for index := range 30 {
		source.traces[index].source = fmt.Sprintf(`{"trace_id": "empty-%02d", "timestamps": {"started_at": 1}}`, index)
	}
	large := "Where is my order?" + strings.Repeat("x", 1<<20)
	source.traces[35].source = strings.ReplaceAll(source.traces[35].source, "Where is my order?", large)
	var log bytes.Buffer

	summary, err := Run(t.Context(), options, &log)

	require.NoError(t, err)
	summary.total()
	assert.Equal(t, 31, summary.NotImported)
	assert.Equal(t, 20, strings.Count(log.String(), "the trace has no spans"))
	assert.Contains(t, log.String(), "would not be imported: trace-0035: the trace is ")
	assert.Contains(t, log.String(), "raise OTLP_TRACES_MAX_BODY_BYTES")
	assert.Zero(t, target.requests)
}

func TestATraceThatStaysBehindCountsInItsOwnMonth(t *testing.T) {
	source, _, options := install(t, 3)
	last := &source.traces[2]
	last.nameless, last.source = true, `{"timestamps": {"started_at": 1}}`
	month := time.UnixMilli(last.startedAt).UTC().Format("2006-01")
	notImported := func(summary *Summary) map[string]int {
		summary.total()
		out := map[string]int{}
		for _, row := range summary.Months {
			if row.NotImported > 0 {
				out[row.Month] = row.NotImported
			}
		}
		return out
	}

	checked, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Equal(t, map[string]int{month: 1}, notImported(checked))

	options.DryRun = true
	dry, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Equal(t, map[string]int{month: 1}, notImported(dry))
}

func TestAStoppedDryRunPromisesNothing(t *testing.T) {
	_, _, options := install(t, 3)
	options.DryRun = true
	ctx, stop := context.WithCancel(t.Context())
	stop()

	_, err := Run(ctx, options, t.Output())

	require.EqualError(t, err, "stopped")
}

func TestRunSendsAgainWhatDidNotLand(t *testing.T) {
	_, target, options := install(t, 9)
	busy, failed := 0, map[string]bool{}
	target.status = func() int {
		if busy++; busy%2 == 1 {
			return http.StatusTooManyRequests
		}
		return 0
	}
	target.answer = func(trace object) result {
		id := textOf(trace["trace_id"])
		if id == "trace-0004" && !failed[id] {
			failed[id] = true
			return result{Status: statusFailed, Error: "storing the trace failed, send it again"}
		}
		return result{Status: statusImported}
	}

	_, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Len(t, target.traces, 9)
}

func TestRunStopsWhenNothingLands(t *testing.T) {
	_, target, options := install(t, 9)
	target.answer = func(object) result { return result{Status: statusFailed, Error: "queue down"} }

	_, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "queue down")
}

func TestRunListsWhatStaysBehind(t *testing.T) {
	source, target, options := install(t, 6)
	source.toxic = "trace-0002"
	target.answer = func(trace object) result {
		value := objectOf(objectOf(listOf(trace["spans"])[0])["input"])
		switch textOf(trace["trace_id"]) {
		case "trace-0003":
			if value["type"] == "chat_messages" {
				return result{Status: statusRejected, Error: "messages"}
			}
		case "trace-0005":
			return result{Status: statusRejected, Error: "not storable"}
		}
		return result{Status: statusImported}
	}

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	summary.total()
	assert.Equal(t, 4, summary.Imported, "messages the install refuses travel as JSON")
	assert.Equal(t, 2, summary.NotImported)
	list, err := os.ReadFile(summary.RejectedFile)
	require.NoError(t, err)
	lines := strings.Split(strings.TrimSpace(string(list)), "\n")
	require.Len(t, lines, 2)
	assert.JSONEq(t, `{"trace_id":"trace-0002","reason":"elasticsearch could not load the document"}`, lines[0])
	assert.JSONEq(t, `{"trace_id":"trace-0005","reason":"not storable"}`, lines[1])
}

func TestRunStopsWhenTheMonthIsFull(t *testing.T) {
	source, target, options := install(t, 4)
	source.traces = append(source.traces, storedTrace(9, time.Now().UTC().Add(-time.Second)))
	options.To = time.Now().UTC()
	target.answer = func(trace object) result {
		if trace["trace_id"] == "trace-0009" {
			return result{Status: statusOverLimit, Counted: true}
		}
		return result{Status: statusImported}
	}

	_, err := Run(t.Context(), options, t.Output())
	require.ErrorIs(t, err, errMonthFull)
	assert.Len(t, target.traces, 4)

	sent := map[string]int{}
	target.answer = func(trace object) result {
		sent[textOf(trace["trace_id"])]++
		return result{Status: statusImported}
	}
	summary, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Equal(t, map[string]int{"trace-0009": 1}, sent, "the first page was on its way when the run stopped")
	summary.total()
	assert.Equal(t, 5, summary.Imported+summary.AlreadyThere)
}

func TestRunHalvesAPageTheClusterCannotLoad(t *testing.T) {
	source, target, options := install(t, 11)
	source.heaviest = 2

	_, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Len(t, target.traces, 11)
}

func TestRunSplitsARequestTheInstallFindsTooLarge(t *testing.T) {
	_, target, options := install(t, 6)
	target.settings.MaxBodyBytes = 2500

	_, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Len(t, target.traces, 6)
	assert.Greater(t, target.requests, 2)
}

func TestCheckNamesTheMissingMonths(t *testing.T) {
	_, target, options := install(t, 5)
	_, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	late := target.traces["trace-0001"]
	delete(target.traces, "trace-0001")
	options.CheckOnly = true

	summary, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "1 traces are not in LangWatch")
	assert.Equal(t, 1, summary.Missing)
	missing, err := os.ReadFile(summary.MissingFile)
	require.NoError(t, err)
	assert.Equal(t, "trace-0001\n", string(missing))

	target.traces["trace-0001"] = late
	_, err = Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.NoFileExists(t, options.Checkpoint+".missing.txt")
}

func TestOpenCheckpointRefusesAnotherImport(t *testing.T) {
	_, _, options := install(t, 3)
	_, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	options.Index = "other-traces"

	_, err = Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "is of another import")
}

func TestParseOptions(t *testing.T) {
	with := surroundings(t, time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC), map[string]string{
		"LANGWATCH_API_KEY": "key", "ELASTICSEARCH_NODE_URL": "http://es:9200/", "LANGWATCH_ENDPOINT": "http://app:5560/",
	})

	options, err := ParseOptions([]string{"-from", "2023-01-31", "-to", "2023-02-01"}, with)
	require.NoError(t, err)
	assert.Equal(t, "http://es:9200", options.ElasticURL)
	assert.Equal(t, time.Date(2023, 2, 1, 23, 59, 59, 999_000_000, time.UTC), options.To)

	var help bytes.Buffer
	with.Stderr, with.Getenv = &help, func(string) string { return "https://elastic:secret-word@es:9200" }
	_, err = ParseOptions([]string{"-h"}, with)
	require.ErrorIs(t, err, flag.ErrHelp)
	assert.Contains(t, help.String(), "ELASTICSEARCH_NODE_URL")
	assert.NotContains(t, help.String(), "secret-word")

	for want, args := range map[string][]string{
		"is not a day":        {"-from", "31-01-2023"},
		"-from is after -to":  {"-from", "2024-01-01", "-to", "2023-01-01"},
		"1 to 200":            {"-batch", "201"},
		"unexpected argument": {"extra"},
		"set -es-url":         {"-es-url", "es:9200"},
	} {
		_, err := ParseOptions(args, with)
		require.ErrorContains(t, err, want)
	}
}
