package codeblock_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// waitsForFile says it started, then runs until the test writes the second file.
const waitsForFile = "import os, time\n" +
	"def execute(started: str, finish: str):\n" +
	"    open(started, 'w').close()\n" +
	"    while not os.path.exists(finish):\n" +
	"        time.sleep(0.01)\n" +
	"    return {'ok': True}\n"

const returnsAtOnce = "def execute():\n    return {'ok': True}\n"

// holdOnlySlot starts a run on an executor with one slot and returns once its
// code runs, with the call that lets it finish.
func holdOnlySlot(t *testing.T, e *codeblock.Executor) (finish func()) {
	t.Helper()
	dir := t.TempDir()
	started, finishFile := filepath.Join(dir, "started"), filepath.Join(dir, "finish")
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = e.Execute(context.Background(), codeblock.Request{
			Code:            waitsForFile,
			Inputs:          map[string]any{"started": started, "finish": finishFile},
			DeclaredOutputs: []string{"ok"},
		})
	}()
	finish = func() {
		_ = os.WriteFile(finishFile, nil, 0o600)
		<-done
	}
	t.Cleanup(finish)
	require.Eventually(t, func() bool {
		_, err := os.Stat(started)
		return err == nil
	}, 20*time.Second, 10*time.Millisecond, "the first run must start")
	return finish
}

func oneSlotExecutor(t *testing.T) *codeblock.Executor {
	t.Helper()
	requirePython(t)
	e, err := codeblock.New(codeblock.Options{DefaultTimeout: 30 * time.Second, MaxConcurrentRuns: 1})
	require.NoError(t, err)
	return e
}

// @scenario "A code run over the limit waits for one that ends"
func TestCodeBlock_ARunOverTheLimitWaitsItsTurn(t *testing.T) {
	e := oneSlotExecutor(t)
	finish := holdOnlySlot(t, e)
	start := time.Now()
	time.AfterFunc(300*time.Millisecond, finish)

	res, err := e.Execute(context.Background(), codeblock.Request{Code: returnsAtOnce, DeclaredOutputs: []string{"ok"}})

	require.NoError(t, err)
	require.Nil(t, res.Error, "%+v", res.Error)
	assert.Equal(t, true, res.Outputs["ok"])
	assert.GreaterOrEqual(t, time.Since(start), 300*time.Millisecond, "it must not run beside the first")
}

// @scenario "A code run that gets no turn within half its time answers busy"
func TestCodeBlock_ARunThatGetsNoTurnAnswersBusy(t *testing.T) {
	e := oneSlotExecutor(t)
	holdOnlySlot(t, e)

	for name, run := range map[string]struct{ request, caller time.Duration }{
		"its own deadline":             {request: 2 * time.Second, caller: time.Minute},
		"the caller's sooner deadline": {caller: 2 * time.Second},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), run.caller)
			defer cancel()
			start := time.Now()
			res, err := e.Execute(ctx, codeblock.Request{
				Code: returnsAtOnce, DeclaredOutputs: []string{"ok"}, Timeout: run.request,
			})
			waited := time.Since(start)

			require.NoError(t, err)
			require.NotNil(t, res.Error)
			assert.Equal(t, codeblock.NotStartedBusy, res.Error.NotStarted)
			assert.False(t, res.TimedOut)
			assert.GreaterOrEqual(t, waited, 900*time.Millisecond)
			assert.Less(t, waited, 1900*time.Millisecond, "the wait takes at most half of the run's time")
		})
	}
}

// @scenario "The time a run waited does not come off its own limit"
func TestCodeBlock_AWaitDoesNotShortenTheRun(t *testing.T) {
	e := oneSlotExecutor(t)
	finish := holdOnlySlot(t, e)
	time.AfterFunc(1500*time.Millisecond, finish)

	res, err := e.Execute(context.Background(), codeblock.Request{
		Code:            "import time\ndef execute():\n    time.sleep(3)\n    return {'ok': True}\n",
		DeclaredOutputs: []string{"ok"},
		Timeout:         4 * time.Second,
	})

	require.NoError(t, err)
	require.Nil(t, res.Error, "%+v", res.Error)
	assert.False(t, res.TimedOut)
}

// @scenario "Code that raises an exception named like the busy answer is an exception"
func TestCodeBlock_AnExceptionCannotPassForBusy(t *testing.T) {
	requirePython(t)
	res, err := newExec(t).Execute(context.Background(), codeblock.Request{
		Code: "class RunnerBusy(Exception):\n    NotStarted = 'busy'\ndef execute():\n    raise RunnerBusy('full')\n",
	})

	require.NoError(t, err)
	require.NotNil(t, res.Error)
	assert.Equal(t, "RunnerBusy", res.Error.Type)
	assert.Empty(t, res.Error.NotStarted)
}
