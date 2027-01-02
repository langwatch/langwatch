package ciguard

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

const weeklyAudit = `on:
  push:
    branches: [main]
  schedule:
    - cron: "17 6 * * 1"
concurrency:
  group: sample-${{ github.ref }}
  cancel-in-progress: true
jobs:
  scan:
    steps:
      - run: scan
  audit:
    if: github.event_name == 'schedule'
    steps:
      - run: audit
`

func scheduledRunsProblems(t *testing.T, replace ...string) []string {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, ciscan.WorkflowDir)
	require.NoError(t, os.MkdirAll(dir, 0o750))
	workflow := strings.NewReplacer(replace...).Replace(weeklyAudit)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "sample.yml"), []byte(workflow), 0o600))
	problems, err := ScheduledRuns(root)
	require.NoError(t, err)

	return problems
}

// @scenario "A push that would cancel a scheduled run's own job is reported"
func TestScheduledRunsReportsAPushThatCancelsThem(t *testing.T) {
	const job = "    if: github.event_name == 'schedule'\n"
	for name, replace := range map[string][]string{
		"a job of its own":         nil,
		"a step of its own":        {job, "", "      - run: audit", "      - if: github.event_name != 'push'\n        run: audit"},
		"a cancel by expression":   {"in-progress: true", "in-progress: ${{ github.event_name != 'merge_group' }}"},
		"a condition in the group": {"${{ github.ref }}", "${{ github.event_name == 'pull_request' && github.head_ref || github.ref }}"},
		"a condition on the cron":  {job, "    if: github.event.schedule == '17 6 * * 1'\n"},
	} {
		problems := scheduledRunsProblems(t, replace...)
		require.Len(t, problems, 1, name)
		assert.Contains(t, problems[0], "sample.yml: a push to main cancels the scheduled run, and audit runs differently", name)
	}
}

// @scenario "A push that would cancel a scheduled run's own job is reported"
func TestScheduledRunsAllowsRunsAPushCannotCancelOrReplaces(t *testing.T) {
	for name, replace := range map[string][]string{
		"the event in the group":    {"sample-", "sample-${{ github.event_name }}-"},
		"the same jobs on a push":   {"    if: github.event_name == 'schedule'\n", ""},
		"runs that queue":           {"in-progress: true", "in-progress: false"},
		"no push":                   {"  push:\n    branches: [main]\n", "  workflow_dispatch:\n"},
		"no schedule":               {"  schedule:\n    - cron: \"17 6 * * 1\"\n", ""},
		"a group without canceling": {"  cancel-in-progress: true\n", ""},
	} {
		assert.Empty(t, scheduledRunsProblems(t, replace...), name)
	}
}

// @scenario "The weekly scans finish whatever is pushed meanwhile"
func TestNoPushCancelsARealScheduledRun(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	problems, err := ScheduledRuns(root)
	require.NoError(t, err)
	assert.Empty(t, problems)
	for _, name := range []string{"code-scanners.yml", "dependency-scanners.yml"} {
		assert.Contains(t, repoWorkflow(t, name).Concurrency.Group, "${{ github.event_name }}", name)
	}
}
