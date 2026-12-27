package esimport

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestATraceThatAlwaysFailsIsPassedAndSaidToBeMissing(t *testing.T) {
	for name, odd := range map[string]string{"among others": "trace-0002", "alone on its page": "trace-0006"} {
		t.Run(name, func(t *testing.T) {
			_, target, options := install(t, 7)
			target.answer = func(trace object) result {
				if textOf(trace["trace_id"]) == odd {
					return result{Status: statusFailed, Error: "the queue is full"}
				}
				return result{Status: statusImported}
			}

			summary, err := Run(t.Context(), options, t.Output())

			require.ErrorContains(t, err, odd)
			require.ErrorContains(t, err, "tries: the queue is full")
			assert.Len(t, target.traces, 6)
			summary.total()
			assert.Equal(t, 1, summary.Failing)
			assert.Equal(t, 0, summary.NotImported)
			assert.Equal(t, 1, summary.Missing)
			list, err := os.ReadFile(summary.MissingFile)
			require.NoError(t, err)
			assert.Equal(t, odd+"\n", string(list))

			options.CheckOnly = true
			_, err = Run(t.Context(), options, t.Output())
			require.ErrorContains(t, err, "1 traces are not in LangWatch")

			options.CheckOnly, target.answer = false, nil
			summary, err = Run(t.Context(), options, t.Output())
			require.NoError(t, err)
			assert.Contains(t, target.traces, odd)
			summary.total()
			assert.Equal(t, 7, summary.Imported)
		})
	}
}

// leaveFailing runs an import that leaves the named traces on the list, all others are stored.
func leaveFailing(t *testing.T, target *fakeLangWatch, options Options, odd ...string) {
	t.Helper()
	target.answer = func(trace object) result {
		if slices.Contains(odd, textOf(trace["trace_id"])) {
			return result{Status: statusFailed, Error: "the queue is full"}
		}
		return result{Status: statusImported}
	}
	_, err := Run(t.Context(), options, t.Output())
	require.ErrorContains(t, err, "the queue is full")
}

func TestKeptTracesThatFailAgainHoldNoOtherBack(t *testing.T) {
	_, target, options := install(t, 40)
	var kept []string
	for index := range 14 {
		kept = append(kept, fmt.Sprintf("trace-%04d", 2*index))
	}
	leaveFailing(t, target, options, kept...)
	target.answer = func(trace object) result {
		if slices.Contains(kept[:7], textOf(trace["trace_id"])) {
			return result{Status: statusFailed, Error: "the queue is full"}
		}
		return result{Status: statusImported}
	}

	summary, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "7 traces are not in LangWatch")
	assert.Len(t, target.traces, 33)
	summary.total()
	assert.Equal(t, 33, summary.Imported)
	assert.Equal(t, 7, summary.Failing)
}

func TestAKeptTraceThatIsGoneHoldsNoOtherBack(t *testing.T) {
	source, target, options := install(t, 9)
	leaveFailing(t, target, options, "trace-0002", "trace-0005")
	target.answer = nil
	source.traces = slices.DeleteFunc(source.traces, func(one stored) bool { return one.id == "trace-0002" })

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Contains(t, target.traces, "trace-0005")
	list, err := os.ReadFile(summary.RejectedFile)
	require.NoError(t, err)
	assert.JSONEq(t, `{"trace_id":"trace-0002","reason":"elasticsearch does not have the trace any more"}`, string(list))
	summary.total()
	assert.Equal(t, 0, summary.Failing)
	assert.Equal(t, 1, summary.NotImported)
}

func TestKeptTracesStayWhileElasticsearchDoesNotAnswer(t *testing.T) {
	source, target, options := install(t, 9)
	leaveFailing(t, target, options, "trace-0002", "trace-0005")
	target.answer, source.broken = nil, 1000

	_, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "reading the trace trace-0002 again")
	source.broken = 0
	summary, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Len(t, target.traces, 9)
	assert.Empty(t, summary.RejectedFile)
}

func TestTheOperatorReadsWhyTheImportStandsStill(t *testing.T) {
	_, target, options := install(t, 9)
	held := 0
	target.status = func() int {
		if held++; held < 15 {
			return http.StatusServiceUnavailable
		}
		return 0
	}
	var screen bytes.Buffer

	_, err := Run(t.Context(), options, &screen)

	require.NoError(t, err)
	assert.Equal(t, 1, strings.Count(screen.String(), "waiting, and trying again: answered 503"))
}

func TestTheLastTryIsFollowedByNoWait(t *testing.T) {
	down := httptest.NewServer(http.HandlerFunc(func(answer http.ResponseWriter, _ *http.Request) {
		answer.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer down.Close()
	var screen bytes.Buffer
	asked := endpoint{
		client: down.Client(), base: down.URL, header: http.Header{}, backoff: time.Millisecond,
		notice: &notice{log: &screen},
	}

	_, err := asked.retrying(t.Context(), question{method: http.MethodGet, tries: patience})

	require.ErrorContains(t, err, "gave up after 3 tries")
	assert.Empty(t, screen.String())

	asked.backoff = time.Hour
	short, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	_, err = asked.retrying(short, question{method: http.MethodGet, tries: 1})
	require.ErrorContains(t, err, "gave up after 1 tries")
}

func TestABatchThatFailedForTheLastTimeIsNotWaitedFor(t *testing.T) {
	_, target, options := install(t, 1)
	posts := 0
	var last time.Time
	target.answer = func(object) result {
		posts, last = posts+1, time.Now()
		return result{Status: statusFailed, Error: "queue down"}
	}
	options.backoff = 10 * time.Millisecond
	sending := sender{langwatch: newLangWatch(options), project: "project_new", batch: 1, maxBytes: 1 << 20, concurrency: 1}
	old := storedTrace(0, time.Now().AddDate(0, -2, 0))
	entry := itemOf(hit{ID: old.id, Source: []byte(old.source)})

	require.NoError(t, sending.send(t.Context(), []*item{entry}))

	assert.Equal(t, attempts, posts)
	assert.Less(t, time.Since(last), sending.wait(attempts-1, nil)/2)
	assert.Contains(t, entry.outcome.Error, "in 8 tries")
}

func TestAnOutageInTheMiddleOfAPageLosesNoTrace(t *testing.T) {
	_, target, options := install(t, 30)
	options.Batch, options.Concurrency = 3, 4
	isDown := func(object) result { return result{Status: statusFailed, Error: "queue down"} }
	target.answer = func(trace object) result {
		if len(target.traces) >= 3 {
			return isDown(trace)
		}
		return result{Status: statusImported}
	}

	_, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "traces in a row were not stored")
	assert.Len(t, target.traces, 3)
	target.answer = nil
	summary, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Len(t, target.traces, 30)
	assert.Empty(t, summary.RejectedFile)
}

func TestALongOutageStopsSmallPagesToo(t *testing.T) {
	_, target, options := install(t, 30)
	options.Batch, options.Concurrency = 2, 2
	target.answer = func(object) result {
		if len(target.traces) >= 4 {
			return result{Status: statusFailed, Error: "queue down"}
		}
		return result{Status: statusImported}
	}

	_, err := Run(t.Context(), options, t.Output())

	require.ErrorContains(t, err, "6 traces in a row were not stored")
	target.answer = nil
	summary, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Len(t, target.traces, 30)
	summary.total()
	assert.Equal(t, 30, summary.Imported+summary.AlreadyThere)
	assert.Equal(t, 0, summary.Failing)
}

func TestTheImportWaitsWhileTheInstallHoldsItBack(t *testing.T) {
	_, target, options := install(t, 9)
	held := 0
	target.status = func() int {
		if held++; held < 15 {
			return http.StatusServiceUnavailable
		}
		return 0
	}

	_, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Len(t, target.traces, 9)
}

func TestARequestTheInstallAnswers413IsHalved(t *testing.T) {
	_, target, options := install(t, 9)
	target.most, target.huge = 1, "trace-0004"

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Len(t, target.traces, 8)
	assert.NotContains(t, target.traces, "trace-0004")
	list, err := os.ReadFile(summary.RejectedFile)
	require.NoError(t, err)
	assert.JSONEq(t, `{"trace_id":"trace-0004","reason":"the install finds the trace too large for one request"}`, string(list))
}

func TestATraceStillBeingStoredIsSentAgain(t *testing.T) {
	_, target, options := install(t, 9)
	_, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	target.unfinished = "trace-0004"
	sent := map[string]int{}
	target.answer = func(trace object) result {
		sent[textOf(trace["trace_id"])]++
		return result{Status: statusImported}
	}
	options.Checkpoint, options.SkipExisting = options.Checkpoint+".second.json", true

	summary, err := Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Equal(t, map[string]int{"trace-0004": 1}, sent)
	summary.total()
	assert.Equal(t, 8, summary.AlreadyThere)
}

func TestTheOnlyTraceOfAPageIsSentAfterAStop(t *testing.T) {
	_, target, options := install(t, 7)
	ctx, stop := context.WithCancel(t.Context())
	target.status = func() int {
		if len(target.traces) < 6 {
			return 0
		}
		stop()
		return http.StatusServiceUnavailable
	}
	_, err := Run(ctx, options, t.Output())
	require.Error(t, err)
	require.Len(t, target.traces, 6)
	target.status = nil

	_, err = Run(t.Context(), options, t.Output())

	require.NoError(t, err)
	assert.Contains(t, target.traces, "trace-0006")
}

func TestCheckCountsTheTracesOutsideTheRange(t *testing.T) {
	source, _, options := install(t, 4)
	source.timeless = append(source.timeless, source.traces[0])
	first, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Equal(t, 1, first.Outside)

	again, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Equal(t, 1, again.Outside, "a second run of a finished import")

	options.CheckOnly = true
	checked, err := Run(t.Context(), options, t.Output())
	require.NoError(t, err)
	assert.Equal(t, 1, checked.Outside)
}
