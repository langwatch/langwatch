package ciguard_test

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// A job under always() still queues for a runner after its run is cancelled,
// and the run that replaced it waits for that job to end.
// @scenario "A cancelled run does not wait for its called checks to report"
func TestCalledChecksEndWithACancelledRun(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	for file, job := range map[string]string{
		"clickhouse-serverless.yml": "clickhouse-serverless-complete",
		"codeql.yml":                "codeql-complete",
		"docs-ci.yml":               "docs-complete",
		"e2e-ci.yml":                "e2e-complete",
		"langevals-ci.yml":          "langevals-complete",
		"langwatch-app-ci.yml":      "langwatch-app-complete",
		"langwatch-nlp-ci.yml":      "langwatch-nlp-complete",
		"mcp-javascript-ci.yml":     "mcp-javascript-complete",
		"sdk-go-ci.yml":             "sdk-go-complete",
		"sdk-javascript-ci.yml":     "sdk-javascript-complete",
	} {
		workflow, err := ciscan.Load(root, ".github/workflows/"+file)
		require.NoError(t, err)
		complete, ok := workflow.Jobs[job]
		require.True(t, ok, "%s has no %s job", file, job)
		assert.Contains(t, complete.If, "!cancelled()", file)
		assert.NotContains(t, complete.If, "always()", file)
	}
}
