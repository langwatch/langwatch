//go:build linux

package codeblock_test

import (
	"context"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// @scenario "on AWS Lambda, a readable interpreter disables code blocks"
func TestAFencedExecutorRefusesAReadableInterpreter(t *testing.T) {
	runChild(t, "fenced-readable-interpreter", "AWS_LAMBDA_RUNTIME_API=127.0.0.1:9001")
}

// @scenario "on AWS Lambda, a readable interpreter disables code blocks"
func TestAnUnfencedExecutorRunsAReadableInterpreter(t *testing.T) {
	runChild(t, "unfenced-readable-interpreter")
}

// runReadableInterpreter runs a trivial block on the host's readable python3.
func runReadableInterpreter(t *testing.T) (*codeblock.Result, string) {
	t.Helper()
	python, err := exec.LookPath("python3")
	require.NoError(t, err)
	resolved, err := filepath.EvalSymlinks(python)
	require.NoError(t, err)
	exe, err := codeblock.New(codeblock.Options{Python: python})
	require.NoError(t, err)
	res, err := exe.Execute(context.Background(), codeblock.Request{
		Code:            trivialBlock,
		DeclaredOutputs: []string{"answer"},
		Timeout:         30 * time.Second,
	})
	require.NoError(t, err)
	return res, resolved
}

func init() {
	acceptsHide["fenced-readable-interpreter"] = true
	lambdaCases["fenced-readable-interpreter"] = func(t *testing.T) {
		t.Helper()
		res, path := runReadableInterpreter(t)
		require.NotNil(t, res.Error, "a fenced executor must refuse a readable interpreter before any run")
		require.Equal(t, codeblock.RunnerErrorType, res.Error.Type)
		assert.Contains(t, res.Error.Message, "code blocks are disabled: the runner cannot keep user code off the Lambda runtime API")
		assert.Contains(t, res.Error.Message, path, "the refusal names the interpreter")
	}
	acceptsHide["unfenced-readable-interpreter"] = true
	lambdaCases["unfenced-readable-interpreter"] = func(t *testing.T) {
		t.Helper()
		res, _ := runReadableInterpreter(t)
		require.Nil(t, res.Error, "off Lambda a readable interpreter runs: %+v", res.Error)
		assert.InDelta(t, 42, res.Outputs["answer"], 0)
	}
}
