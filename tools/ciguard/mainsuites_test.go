package ciguard_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
	"github.com/langwatch/langwatch/tools/ciguard"
)

// realAppCI is this repository's workflow, the shape every broken copy starts from.
func realAppCI(t *testing.T) string {
	t.Helper()
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	raw, err := os.ReadFile(filepath.Join(root, ciguard.AppCIWorkflow))
	require.NoError(t, err)

	return string(raw)
}

func mainSuitesProblems(t *testing.T, workflow string) []string {
	t.Helper()
	root := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(root, ".github", "workflows"), 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(root, ciguard.AppCIWorkflow), []byte(workflow), 0o600))
	problems, err := ciguard.MainSuites(root)
	require.NoError(t, err)

	return problems
}

func breakEach(t *testing.T, good string, cases map[string][2]string) {
	t.Helper()
	for name, swap := range cases {
		t.Run(name+" is refused", func(t *testing.T) {
			require.Contains(t, good, swap[0], "the fixture no longer holds the line this case breaks")
			assert.NotEmpty(t, mainSuitesProblems(t, strings.Replace(good, swap[0], swap[1], 1)))
		})
	}
}

const suiteShards = "shard: ${{ fromJSON(needs.affected.outputs.shards || '[1, 2, 3, 4, 5, 6, 7, 8]') }}"

// @scenario "The package suites job reads the selection and falls back to everything"
func TestTheSuiteSelectionFallsBackToEverything(t *testing.T) {
	breakEach(t, realAppCI(t), map[string][2]string{
		"a shard list with no fallback": {
			suiteShards,
			"shard: ${{ fromJSON(needs.affected.outputs.shards) }}",
		},
		"a selection on every event": {
			"id: reach\n        if: steps.pick.outputs.narrowed == 'true'\n",
			"id: reach\n",
		},
		"a selection whose failure fails the job": {
			"id: reach\n        if: steps.pick.outputs.narrowed == 'true'\n        continue-on-error: true\n",
			"id: reach\n        if: steps.pick.outputs.narrowed == 'true'\n",
		},
		"projects with no fallback": {
			"steps.reach.outputs.projects || steps.pick.outputs.projects",
			"steps.reach.outputs.projects",
		},
		"shards from another step": {
			"shards: ${{ steps.reach.outputs.shards }}",
			"shards: ${{ steps.pick.outputs.shards }}",
		},
	})
}

// @scenario "A push to main splits the package suites over eight jobs"
func TestMainSplitsThePackageSuitesLikeAPullRequest(t *testing.T) {
	good := realAppCI(t)
	t.Run("this repository's workflow passes", func(t *testing.T) {
		assert.Empty(t, mainSuitesProblems(t, good))
	})

	breakEach(t, good, map[string][2]string{
		"a main push that waits for the run before it": {
			"cancel-in-progress: true",
			"cancel-in-progress: ${{ github.event_name != 'push' || github.ref != 'refs/heads/main' }}",
		},
		"one shard on main": {
			suiteShards,
			"shard: ${{ fromJSON(github.event_name == 'push' && '[1]' || '[1, 2, 3, 4, 5, 6, 7, 8]') }}",
		},
		"a split read from another job": {
			suiteShards,
			"shard: ${{ fromJSON(needs.changes.outputs.shards) }}",
		},
		"a longer timeout on main": {
			"timeout-minutes: 45\n\n    steps:",
			"timeout-minutes: ${{ github.ref == 'refs/heads/main' && 120 || 45 }}\n\n    steps:",
		},
		"a fixed shard total": {
			"PACKAGE_SUITES_SHARD: ${{ matrix.shard }}/${{ strategy.job-total }}",
			"PACKAGE_SUITES_SHARD: ${{ matrix.shard }}/8",
		},
		"a suite-result cache keyed by the event": {
			"key: ${{ runner.os }}-nx-suites-${{ matrix.shard }}-${{ github.sha }}",
			"key: ${{ runner.os }}-nx-suites-${{ matrix.shard }}-${{ github.event_name }}-${{ github.sha }}",
		},
		"a suite-result cache shared by every shard": {
			"key: ${{ runner.os }}-nx-suites-${{ matrix.shard }}-${{ github.sha }}",
			"key: ${{ runner.os }}-nx-suites-all-${{ github.sha }}",
		},
	})
}

func TestMainSuitesReportsRatherThanFailsOnOtherLegalShapes(t *testing.T) {
	good := realAppCI(t)
	for name, swap := range map[string][2]string{
		"a scalar concurrency group": {
			"concurrency:\n",
			"concurrency: one-group\nx-old-concurrency:\n",
		},
		"a matrix that is one expression": {
			"matrix:\n        " + suiteShards,
			"matrix: ${{ fromJSON(needs.changes.outputs.suites-matrix) }}",
		},
	} {
		t.Run(name+" is a problem, not an error", func(t *testing.T) {
			require.Contains(t, good, swap[0])
			assert.NotEmpty(t, mainSuitesProblems(t, strings.Replace(good, swap[0], swap[1], 1)))
		})
	}
}

// @scenario "A red package-suites run on main posts to Slack"
func TestARedOrTimedOutMainSuitesRunPostsToSlack(t *testing.T) {
	good := realAppCI(t)

	breakEach(t, good, map[string][2]string{
		"no Slack job": {
			`go run ./cmd/slacknotify -job "package-suites"`,
			"echo skipped",
		},
		"a timeout that does not post": {
			" || needs.package-suites.result == 'cancelled')",
			")",
		},
		"a Slack job that posts for a run a newer push canceled": {
			"if: ${{ !cancelled() && github.event_name == 'push'",
			"if: ${{ always() && github.event_name == 'push'",
		},
		"a Slack job that runs only on success": {
			"if: ${{ !cancelled() && github.event_name == 'push'",
			"if: ${{ github.event_name == 'push'",
		},
	})
}
