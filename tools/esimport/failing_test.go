package esimport

import (
	"context"
	"net/http"
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestOneTraceThatAlwaysFailsDoesNotStopTheImport(t *testing.T) {
	for name, failing := range map[string]string{"among others": "trace-0002", "alone on its page": "trace-0006"} {
		t.Run(name, func(t *testing.T) {
			_, target, options := install(t, 7)
			target.answer = func(trace object) result {
				if textOf(trace["trace_id"]) == failing {
					return result{Status: statusFailed, Error: "too large to queue"}
				}
				return result{Status: statusImported}
			}

			summary, err := Run(t.Context(), options, t.Output())

			require.NoError(t, err)
			assert.Len(t, target.traces, 6)
			summary.total()
			assert.Equal(t, 1, summary.NotImported)
			list, err := os.ReadFile(summary.RejectedFile)
			require.NoError(t, err)
			assert.Contains(t, string(list), failing)
			assert.Contains(t, string(list), "tries: too large to queue")
		})
	}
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
