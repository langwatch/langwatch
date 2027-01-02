package ciguard_test

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

const (
	botsReleaseBranch = "startsWith(github.head_ref, 'release-please--') && github.event.pull_request.user.login == 'langwatch-agent'"
	notARelease       = "needs.changes.outputs.release != 'true'"
)

// releaseCondition is the expression behind the changes job's release output.
func releaseCondition(t *testing.T) string {
	t.Helper()
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	raw, err := os.ReadFile(filepath.Join(root, ciscan.WorkflowDir, "langwatch-app-ci.yml"))
	require.NoError(t, err)
	match := regexp.MustCompile(`(?m)^      release: \$\{\{ (.+) \}\}$`).FindStringSubmatch(string(raw))
	require.NotNil(t, match, "the changes job has no release output")
	return match[1]
}

// releaseStep is the changes job's step that reads what a release pull request changes.
func releaseStep(t *testing.T) ciscan.Step {
	t.Helper()
	steps := appWorkflow(t).Jobs["changes"].Steps
	at := slices.IndexFunc(steps, func(s ciscan.Step) bool { return s.ID == "release" })
	require.GreaterOrEqual(t, at, 0, "the changes job has no release step")
	return steps[at]
}

// @scenario "A release pull request skips the jobs no version can fail"
func TestAReleasePullRequestRunsOnlyTheStaticChecks(t *testing.T) {
	workflow := appWorkflow(t)
	for _, name := range []string{"affected", "typecheck", "lint-types", "clients", "test-unit"} {
		assert.True(t, strings.HasSuffix(workflow.Jobs[name].If, " && "+notARelease), "%s runs for a release", name)
	}
	assert.NotContains(t, workflow.Jobs["checks"].If, "outputs.release")

	steps := workflow.Jobs["checks"].Steps
	prepare := slices.IndexFunc(steps, func(s ciscan.Step) bool { return s.ID == "prepare" })
	require.GreaterOrEqual(t, prepare, 0)
	assert.Contains(t, steps[prepare].If, notARelease)
	for _, kept := range []string{"Check the workspace invariants (ADR-076)", "Architecture policy tests (blocking)", "Architecture lint (blocking)", "Test guard-breaking-change-scope.ts"} {
		at := slices.IndexFunc(steps, func(s ciscan.Step) bool { return s.Name == kept })
		require.GreaterOrEqual(t, at, 0, kept)
		assert.NotContains(t, steps[at].If, "release", kept)
		assert.NotContains(t, steps[at].If, "steps.prepare", kept)
	}

	gate := workflow.Jobs["langwatch-app-complete"].Steps[0]
	allowed, _ := gate.StringWith("allowed-skips")
	for _, name := range []string{"affected", "typecheck", "lint-types", "clients", "test-unit"} {
		assert.Contains(t, strings.Split(allowed, ", "), name)
	}
}

// @scenario "Only the release bot's own pull request skips them"
func TestTheReleaseSkipNeedsTheBotAndTheBranch(t *testing.T) {
	condition := releaseCondition(t)
	assert.Contains(t, condition, "&& steps.release.outputs.only == 'true'")
	assert.Contains(t, condition, "&& !contains(github.event.pull_request.labels.*.name, 'ci:full')")
	assert.NotContains(t, condition, "||")
	assert.Equal(t, "github.event_name == 'pull_request' && "+botsReleaseBranch, releaseStep(t).If)
}

// @scenario "A release check that gives no answer runs every job"
func TestAFailedReleaseCheckSkipsNothing(t *testing.T) {
	step := releaseStep(t)
	assert.Contains(t, step.Run, "set -euo pipefail\n")
	assert.Contains(t, step.Run, "go run ./cmd/releasediff ")
	assert.Contains(t, step.Run, `>> "$GITHUB_OUTPUT"`)
}

// @scenario "Main and the merge queue run every job on a release"
func TestOnlyAPullRequestSkipsForARelease(t *testing.T) {
	assert.True(t, strings.HasPrefix(releaseCondition(t), "github.event_name == 'pull_request' && "))
}
