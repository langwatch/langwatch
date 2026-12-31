package ciguard_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// typeChecks are the jobs that stop a pull request's run, by the step that decides it.
var typeChecks = map[string]string{"typecheck": "types", "lint-types": "lint"}

func appWorkflow(t *testing.T) *ciscan.Workflow {
	t.Helper()
	return loadWorkflow(t, "langwatch-app-ci.yml")
}

func loadWorkflow(t *testing.T, file string) *ciscan.Workflow {
	t.Helper()
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	workflow, err := ciscan.Load(root, ".github/workflows/"+file)
	require.NoError(t, err)
	return workflow
}

func stopStep(t *testing.T, steps []ciscan.Step) ciscan.Step {
	t.Helper()
	require.NotEmpty(t, steps)
	last := steps[len(steps)-1]
	require.Contains(t, last.Run, "gh run cancel", "stopping the run is the job's last step, after its own result is out")
	return last
}

// @scenario "A pull request with wrong types stops its long suites"
func TestWrongTypesStopThePullRequestsRun(t *testing.T) {
	workflow := appWorkflow(t)
	for name, check := range typeChecks {
		steps := workflow.Jobs[name].Steps
		assert.True(t, slices.ContainsFunc(steps, func(s ciscan.Step) bool { return s.ID == check }), "%s has no %s step", name, check)
		stop := stopStep(t, steps)
		assert.Contains(t, stop.If, "failure()", name)
		assert.Contains(t, stop.If, "steps."+check+".outcome == 'failure'", name)
		assert.Equal(t, true, stop.ContinueOnError, "%s: a fork's token cannot cancel", name)
	}
	var needs []string
	suites := workflow.Jobs["package-suites"].Needs
	require.NoError(t, suites.Decode(&needs))
	for _, need := range needs {
		assert.NotContains(t, typeChecks, need, "the suites start beside the type checks")
	}
	assert.True(t, strings.HasPrefix(loadWorkflow(t, "pr.yml").Jobs["ci-complete"].If, "always()"), "ci-complete reports a stopped run")
}

// @scenario "A failed type check never stops a run outside a pull request"
func TestOnlyAPullRequestsRunIsStopped(t *testing.T) {
	workflow := appWorkflow(t)
	for name := range typeChecks {
		stop := stopStep(t, workflow.Jobs[name].Steps)
		assert.Contains(t, stop.If, "github.event_name == 'pull_request' &&", name)
		assert.Contains(t, stop.If, "!contains(github.event.pull_request.labels.*.name, 'ci:full')", name)
		assert.NotContains(t, stop.If, "||", name)
	}
}
