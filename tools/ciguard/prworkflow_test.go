package ciguard

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

const calledWorkflow = `name: %[1]s
on:
  workflow_call:
  push:
    branches: [main]
concurrency:
  group: %[1]s-${{ github.ref }}
jobs:
  changes:
    runs-on: ubuntu-latest
    steps:
      - uses: ./.github/actions/detect-changes
        with:
          filters: |
            relevant:
              - '%[1]s/**'
            ingest:
              - 'ingest/%[1]s/**'
`

// prTree writes a tree that keeps every promise, then lets edit break one.
func prTree(t *testing.T, edit func(name, content string) string) string {
	t.Helper()
	root := t.TempDir()
	write := func(rel, content string) {
		path := filepath.Join(root, rel)
		require.NoError(t, os.MkdirAll(filepath.Dir(path), 0o750))
		require.NoError(t, os.WriteFile(path, []byte(edit(rel, content)), 0o600))
	}
	var outputs, calls, results, skips strings.Builder
	for _, call := range PRCalls {
		called := fmt.Sprintf(calledWorkflow, call.Key)
		if call.Key == earlyCall {
			called = earlyAppWorkflow(called)
		}
		write(filepath.Join(ciscan.WorkflowDir, call.File), called)
		fmt.Fprintf(&outputs, "      %[1]s: ${{ steps.filter.outputs.%[1]s || steps.force.outputs.all }}\n", call.Key)
		fmt.Fprintf(&calls, "  %[1]s:\n    needs: changes\n    if: needs.changes.outputs.%[1]s == 'true'\n    uses: ./.github/workflows/%[2]s\n", call.Key, call.File)
		if call.Key == earlyCall {
			calls.WriteString("    permissions:\n      statuses: write\n")
		}
		fmt.Fprintf(&skips, "%s, ", call.Key)
	}
	for _, context := range PRRequired {
		if slices.Contains(PREarly, context) {
			fmt.Fprintf(&results, "            %[1]s=${{ needs.app.outputs.%[1]s || needs.app.result }}\n", context)
			continue
		}
		fmt.Fprintf(&results, "            %s=${{ needs.app.result }}\n", context)
	}
	write(PRWorkflowFile, "name: pr\non:\n  pull_request:\njobs:\n  changes:\n    outputs:\n"+outputs.String()+calls.String()+
		"  format:\n    uses: ./"+FormatWorkflow+"\n  ci-complete:\n    needs: [changes, format]\n    steps:\n      - env:\n          RESULTS: >-\n"+results.String()+
		"          CHANGES: ${{ needs.changes.result }}\n"+
		"        run: case \"$result\" in success | skipped) state=success ;; esac; [ \"$CHANGES\" = success ] || state=failure\n"+
		"      - uses: re-actors/alls-green@v1\n        with:\n          allowed-skips: "+strings.TrimSuffix(skips.String(), ", ")+"\n")
	write(FormatWorkflow, "on:\n  workflow_call:\n  push:\n    branches: [main]\njobs:\n  oxfmt:\n    steps:\n      - run: pnpm format:check\n")
	filters, err := PRFilters(root)
	require.NoError(t, err)
	write(PRFiltersFile, filters)

	return root
}

func keep(_, content string) string { return content }

// earlyAppWorkflow adds the jobs that post PREarly themselves to the app's called workflow.
func earlyAppWorkflow(called string) string {
	var outputs, jobs strings.Builder
	outputs.WriteString("  workflow_call:\n    outputs:\n")
	for _, context := range PREarly {
		fmt.Fprintf(&outputs, "      %[1]s:\n        value: ${{ jobs.%[1]s.outputs.result }}\n", context)
		fmt.Fprintf(&jobs, "  %[1]s:\n    outputs:\n      result: ${{ steps.verdict.outputs.result }}\n"+
			"    permissions:\n      statuses: write\n    steps:\n      - id: verdict\n        if: always()\n"+
			"        uses: ./.github/actions/post-required-status\n        with:\n          context: %[1]s\n          status: ${{ job.status }}\n", context)
	}

	return strings.Replace(called, "  workflow_call:\n", outputs.String(), 1) + jobs.String()
}

// @scenario "A required check of the app posts as soon as its own job ends"
func TestPRWorkflowReportsAnEarlyCheckLeftToTheWholeCall(t *testing.T) {
	problems, err := PRWorkflow(prTree(t, func(name, content string) string {
		if name == PRWorkflowFile {
			return strings.Replace(content, "typecheck=${{ needs.app.outputs.typecheck || needs.app.result }}", "typecheck=${{ needs.app.result }}", 1)
		}
		if strings.HasSuffix(name, "langwatch-app-ci.yml") {
			return strings.Replace(content, "          context: build\n", "          context: typecheck\n", 1)
		}

		return content
	}))
	require.NoError(t, err)
	require.Len(t, problems, 2)
	require.Contains(t, problems[0], "ci-complete does not post typecheck from its own job")
	require.Contains(t, problems[1], "job build does not post build")
}

// @scenario "A required check of the app posts as soon as its own job ends"
func TestPRWorkflowReportsAnEarlyCheckWithoutTheRightToPost(t *testing.T) {
	problems, err := PRWorkflow(prTree(t, func(name, content string) string {
		if name == PRWorkflowFile {
			return strings.Replace(content, "    permissions:\n      statuses: write\n", "", 1)
		}
		if strings.HasSuffix(name, "langwatch-app-ci.yml") {
			return strings.Replace(content, "value: ${{ jobs.build.outputs.result }}", "value: ${{ jobs.typecheck.outputs.result }}", 1)
		}

		return content
	}))
	require.NoError(t, err)
	require.ElementsMatch(t, []string{
		PRWorkflowFile + ": job app does not grant statuses: write",
		".github/workflows/langwatch-app-ci.yml: workflow_call output build is not the build job's result",
	}, problems)
}

func TestPRWorkflowAcceptsATreeThatKeepsEveryPromise(t *testing.T) {
	problems, err := PRWorkflow(prTree(t, keep))
	require.NoError(t, err)
	require.Empty(t, problems)
}

func TestPRWorkflowAcceptsTheRealTree(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	problems, err := PRWorkflow(root)
	require.NoError(t, err)
	require.Empty(t, problems)
}

// @scenario "Each product check starts only when a change reaches its own paths"
func TestPRFiltersHoldEveryPathACheckConsults(t *testing.T) {
	root := prTree(t, keep)
	filters, err := PRFilters(root)
	require.NoError(t, err)
	require.Contains(t, filters, "docs:\n  - \"docs/**\"\n  - \"ingest/docs/**\"\n  - \".github/workflows/pr.yml\"\n  - \".github/pr-filters.yml\"\n")

	stale := filepath.Join(root, ciscan.WorkflowDir, "docs-ci.yml")
	content, err := os.ReadFile(stale)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(stale, []byte(strings.Replace(string(content), "'docs/**'", "'docs/**'\n              - 'more/**'", 1)), 0o600)) //nolint:gosec // G703: a path under t.TempDir
	problems, err := PRWorkflow(root)
	require.NoError(t, err)
	require.Contains(t, problems, PRFiltersFile+" is stale: run `go run ./cmd/prfilters`")
}

// @scenario "pr.yml is the only way a pull request starts a product check"
func TestPRWorkflowReportsACheckThatStartsItself(t *testing.T) {
	problems, err := PRWorkflow(prTree(t, func(name, content string) string {
		if strings.HasSuffix(name, "e2e-ci.yml") {
			return strings.Replace(content, "  workflow_call:\n", "  pull_request:\n", 1)
		}
		if name == PRWorkflowFile {
			return strings.Replace(content, "    if: needs.changes.outputs.nlp == 'true'\n", "", 1)
		}

		return content
	}))
	require.NoError(t, err)
	require.Contains(t, problems, ".github/workflows/e2e-ci.yml: cannot be called (no workflow_call)")
	require.Contains(t, problems, ".github/workflows/e2e-ci.yml: still starts on pull_request; pr.yml starts it")
	require.Contains(t, problems, PRWorkflowFile+": job nlp is not started on its changes key")
}

// callDocsSite makes the docs check call docs-site.yml, whose filter holds the given path.
func callDocsSite(t *testing.T, on, path string) string {
	t.Helper()
	root := prTree(t, func(name, content string) string {
		if strings.HasSuffix(name, "docs-ci.yml") {
			return content + "  site:\n    needs: changes\n    uses: ./.github/workflows/docs-site.yml\n"
		}

		return content
	})
	site := strings.NewReplacer("  workflow_call:\n", on, "ingest/docs-site/**", path).Replace(fmt.Sprintf(calledWorkflow, "docs-site"))
	site = strings.Replace(site, "'docs-site/**'", "'docs/**'", 1)
	require.NoError(t, os.WriteFile(filepath.Join(root, ciscan.WorkflowDir, "docs-site.yml"), []byte(site), 0o600))

	return root
}

// @scenario "A workflow a product check calls keeps the same promises"
func TestPRWorkflowReadsTheWorkflowsACheckCalls(t *testing.T) {
	problems, err := PRWorkflow(callDocsSite(t, "  workflow_call:\n", "docs/**"))
	require.NoError(t, err)
	require.Empty(t, problems)

	problems, err = PRWorkflow(callDocsSite(t, "  workflow_call:\n  pull_request:\n", "apps/docs/**"))
	require.NoError(t, err)
	require.Equal(t, []string{
		".github/workflows/docs-site.yml: still starts on pull_request; pr.yml starts it",
		".github/workflows/docs-ci.yml: calls .github/workflows/docs-site.yml, whose paths its own filters miss: apps/docs/**",
	}, problems)
}

// @scenario "A broken docs link blocks the merge"
func TestDocsCompleteWaitsForTheSitesChecks(t *testing.T) {
	docs := repoWorkflow(t, "docs-ci.yml")
	site := docs.Jobs["site"]
	require.Equal(t, "needs.changes.outputs.site-checks == 'true' && github.event_name != 'push'", site.If)
	var needs []string
	complete := docs.Jobs["docs-complete"]
	require.NoError(t, complete.Needs.Decode(&needs))
	require.Contains(t, needs, "site")

	links := repoWorkflow(t, "docs-site.yml").Jobs["links"]
	require.Empty(t, links.If, "a built site always has its links checked")
	check := links.Steps[slices.IndexFunc(links.Steps, func(s ciscan.Step) bool { return s.Name == "Check internal links" })]
	require.Contains(t, check.Run, "test:links")
	require.Nil(t, check.ContinueOnError)
}

// GitHub refuses to start a run whose called jobs ask for more than their caller grants.
// @scenario "A broken docs link blocks the merge"
func TestTheDocsCallsGrantWhatTheSitesJobsDeclare(t *testing.T) {
	rank := map[string]int{"read": 1, "write": 2}
	callers := map[string]ciscan.Permissions{
		"pr.yml":      repoWorkflow(t, "pr.yml").Jobs["docs"].Permissions,
		"docs-ci.yml": repoWorkflow(t, "docs-ci.yml").Jobs["site"].Permissions,
	}
	for name, job := range repoWorkflow(t, "docs-site.yml").Jobs {
		for scope, grant := range job.Permissions.Scopes {
			for caller, granted := range callers {
				require.GreaterOrEqual(t, rank[granted.Scopes[scope]], rank[grant], "%s: %s of %s", caller, scope, name)
			}
		}
	}
}

// @scenario "A change to any change-detector filter runs the pathspec parity test"
func TestTheParityTestRunsForEveryWorkflowItCompares(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	paths := filterPaths(t, rawWorkflow(t, "langwatch-app-ci.yml"), "ci-scripts")
	workflows, err := ciscan.LoadAll(root)
	require.NoError(t, err)
	compared := 0
	for _, workflow := range workflows {
		file, err := loadPRFile(root, workflow.Path)
		require.NoError(t, err)
		startsForPullRequests := slices.ContainsFunc(workflow.On.Events, func(event string) bool {
			return slices.Contains([]string{"pull_request", "pull_request_target", "workflow_call"}, event)
		})
		if !startsForPullRequests || len(filterBodies(file)) == 0 {
			continue
		}
		compared++
		require.Contains(t, paths, workflow.Path)
	}
	require.Positive(t, compared)
	require.Contains(t, repoWorkflow(t, "langwatch-app-ci.yml").Jobs["checks"].If, "needs.changes.outputs.ci-scripts == 'true'")
}

// @scenario "Called checks never cancel each other"
func TestPRWorkflowReportsAGroupNamedAfterTheCaller(t *testing.T) {
	problems, err := PRWorkflow(prTree(t, func(name, content string) string {
		if strings.HasSuffix(name, "codeql.yml") {
			return strings.Replace(content, "group: codeql-", "group: ${{ github.workflow }}-", 1)
		}

		return content
	}))
	require.NoError(t, err)
	require.Contains(t, problems, ".github/workflows/codeql.yml: concurrency group is named after the caller (github.workflow)")
}

// @scenario "The checks main requires keep reporting"
func TestPRWorkflowReportsARequiredCheckLeftUnposted(t *testing.T) {
	problems, err := PRWorkflow(prTree(t, func(name, content string) string {
		if name == PRWorkflowFile {
			content = strings.Replace(content, "            e2e-complete=${{ needs.app.result }}\n", "", 1)
			return strings.Replace(content, "success | skipped)", "success)", 1)
		}

		return content
	}))
	require.NoError(t, err)
	require.Len(t, problems, 2)
	require.Contains(t, problems[0], "ci-complete posts")
	require.Contains(t, problems, PRWorkflowFile+": ci-complete does not count a skipped call as passed")
}

// @scenario "A failed change check fails every check main requires"
func TestPRWorkflowReportsPassesPostedWhenChangesFailed(t *testing.T) {
	problems, err := PRWorkflow(prTree(t, func(name, content string) string {
		if name == PRWorkflowFile {
			return strings.Replace(content, `; [ "$CHANGES" = success ] || state=failure`, "", 1)
		}

		return content
	}))
	require.NoError(t, err)
	require.Contains(t, problems, PRWorkflowFile+": ci-complete posts passes when changes failed and every call skipped")
}

// @scenario "The merge queue runs every product check"
func TestPRWorkflowReportsACheckTheMergeQueueSkips(t *testing.T) {
	problems, err := PRWorkflow(prTree(t, func(name, content string) string {
		if name == PRWorkflowFile {
			return strings.Replace(content, "steps.filter.outputs.mcp || steps.force.outputs.all", "steps.filter.outputs.mcp", 1)
		}

		return content
	}))
	require.NoError(t, err)
	require.Contains(t, problems, PRWorkflowFile+": changes output mcp is not forced true in the merge queue")
}
