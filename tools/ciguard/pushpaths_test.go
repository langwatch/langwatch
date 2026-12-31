package ciguard

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

func pushPathsProblems(t *testing.T, on string) []string {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, ciscan.WorkflowDir)
	require.NoError(t, os.MkdirAll(dir, 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "sample.yml"), []byte(on+"jobs: {}\n"), 0o600))
	problems, err := PushPaths(root)
	require.NoError(t, err)

	return problems
}

const filteredPullRequest = `on:
  pull_request:
    paths: ["pkg/**", "go.work"]
  push:
    branches: [main]
`

// @scenario "A path pull requests are checked on and main is not is reported"
func TestPushPathsReportsAPathMainSkips(t *testing.T) {
	problems := pushPathsProblems(t, filteredPullRequest+"    paths: [\"pkg/**\"]\n")
	require.Len(t, problems, 1)
	assert.Contains(t, problems[0], "sample.yml: on.push.paths misses go.work")
}

// @scenario "A path pull requests are checked on and main is not is reported"
func TestPushPathsAllowsAWiderPush(t *testing.T) {
	assert.Empty(t, pushPathsProblems(t, filteredPullRequest))
	assert.Empty(t, pushPathsProblems(t, filteredPullRequest+"    paths: [\"pkg/**\", \"go.work\", \"pnpm-lock.yaml\"]\n"))
}
