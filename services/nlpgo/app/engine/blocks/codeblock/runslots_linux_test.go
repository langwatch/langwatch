//go:build linux

package codeblock_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// callsTheURL asks the given address and returns what it answered.
const callsTheURL = "import urllib.request\n" +
	"def execute(url: str):\n" +
	"    return {'body': urllib.request.urlopen(url, timeout=20).read().decode()}\n"

// The LangWatch stand-in runs code of its own to answer, on the executor whose
// only slot the calling run took.
//
// @scenario "Code that calls LangWatch does not hold back the code LangWatch runs for it"
func TestCodeBlock_ARunLendsItsSlotWhileItCallsLangWatch(t *testing.T) {
	requirePython(t)
	var e *codeblock.Executor
	langwatch := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		res, err := e.Execute(r.Context(), codeblock.Request{
			Code: returnsAtOnce, DeclaredOutputs: []string{"ok"}, Timeout: 10 * time.Second,
		})
		if err != nil || res.Error != nil {
			_, _ = w.Write([]byte("busy"))
			return
		}
		_, _ = w.Write([]byte("nested run finished"))
	}))
	defer langwatch.Close()

	e, err := codeblock.New(codeblock.Options{
		DefaultTimeout: 30 * time.Second, MaxConcurrentRuns: 1, SandboxEndpoint: langwatch.URL,
	})
	require.NoError(t, err)

	res, err := e.Execute(context.Background(), codeblock.Request{
		Code: callsTheURL, Inputs: map[string]any{"url": langwatch.URL}, DeclaredOutputs: []string{"body"},
	})
	require.NoError(t, err)
	require.Nil(t, res.Error, "%+v", res.Error)
	assert.Equal(t, "nested run finished", res.Outputs["body"])

	// The slot came back exactly once: a run still takes it, and only one.
	holdOnlySlot(t, e)
	busy, err := e.Execute(context.Background(), codeblock.Request{Code: returnsAtOnce, Timeout: time.Second})
	require.NoError(t, err)
	require.NotNil(t, busy.Error)
	assert.Equal(t, codeblock.NotStartedBusy, busy.Error.NotStarted)
}
