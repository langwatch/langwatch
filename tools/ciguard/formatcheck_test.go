package ciguard

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// formatTree breaks one promise in one file of a tree that keeps them all.
func formatTree(t *testing.T, rel, old, replacement string) []string {
	t.Helper()
	root := prTree(t, func(name, content string) string {
		if name != rel {
			return content
		}
		require.Contains(t, content, old)

		return strings.Replace(content, old, replacement, 1)
	})
	problems, err := PRWorkflow(root)
	require.NoError(t, err)

	return problems
}

// @scenario "The format check runs on every pull request and merge queue run"
func TestFormatCheckReportsACallSomethingCanSkip(t *testing.T) {
	want := []string{PRWorkflowFile + ": job format must have no if and no needs, so nothing can skip it"}
	call := "  format:\n"
	require.Equal(t, want, formatTree(t, PRWorkflowFile, call, call+"    needs: changes\n"))
	require.Equal(t, want, formatTree(t, PRWorkflowFile, call, call+"    if: needs.changes.outputs.app == 'true'\n"))
}

// @scenario "The format check runs on every pull request and merge queue run"
func TestFormatCheckReportsAJobOrStepSomethingCanSkip(t *testing.T) {
	want := []string{FormatWorkflow + ": job oxfmt and its format step must have no if and no needs"}
	require.Equal(t, want, formatTree(t, FormatWorkflow, "  oxfmt:\n", "  oxfmt:\n    if: github.event_name == 'push'\n"))
	require.Equal(t, want, formatTree(t, FormatWorkflow, "      - run:", "      - if: github.event_name == 'push'\n        run:"))
}

// @scenario "The format check runs on every pull request and merge queue run"
func TestFormatCheckReportsACommandThatIsOnlyMentioned(t *testing.T) {
	want := []string{FormatWorkflow + ": no job runs pnpm format:check"}
	for _, run := range []string{"true", "echo 'pnpm format:check'", "|\n          # pnpm format:check\n          true", "pnpm format:check || true"} {
		require.Equal(t, want, formatTree(t, FormatWorkflow, "pnpm format:check", run), run)
	}
	require.Empty(t, formatTree(t, FormatWorkflow, "pnpm format:check", "|\n          if pnpm  format:check; then exit 0; fi\n          exit 1"))
}

// @scenario "An unformatted file blocks the merge"
func TestFormatCheckReportsAConditionThatPassesOnUnformattedFiles(t *testing.T) {
	want := []string{FormatWorkflow + ": job oxfmt runs pnpm format:check as an if's condition, so its script must end in exit 1 and exit 0 only there"}
	check := "|\n          if pnpm format:check; then exit 0; fi\n          "
	for _, rest := range []string{"pnpm format", "exit 0", "exit 0\n          exit 1", "if true; then\n            exit 1\n          fi", "echo exit 1"} {
		require.Equal(t, want, formatTree(t, FormatWorkflow, "pnpm format:check", check+rest), rest)
	}
}

// @scenario "An unformatted file blocks the merge"
func TestFormatCheckReportsAFailureCiCompleteIgnores(t *testing.T) {
	require.Equal(t, []string{PRWorkflowFile + ": ci-complete does not need format"},
		formatTree(t, PRWorkflowFile, "    needs: [changes, format]\n", "    needs: [changes]\n"))

	want := []string{FormatWorkflow + ": job oxfmt and its format step must not set continue-on-error"}
	require.Equal(t, want, formatTree(t, FormatWorkflow, "  oxfmt:\n", "  oxfmt:\n    continue-on-error: true\n"))
	require.Equal(t, want, formatTree(t, FormatWorkflow, "      - run:", "      - continue-on-error: true\n        run:"))

	allowed := []string{PRWorkflowFile + ": ci-complete must allow no failures"}
	require.Equal(t, allowed, formatTree(t, PRWorkflowFile, "          allowed-skips: ", "          allowed-failures: format\n          allowed-skips: "))
	require.Equal(t, allowed, formatTree(t, PRWorkflowFile, "      - uses: re-actors", "      - continue-on-error: true\n        uses: re-actors"))
	require.Equal(t, allowed, formatTree(t, PRWorkflowFile, "  ci-complete:\n", "  ci-complete:\n    continue-on-error: true\n"))

	skipped := formatTree(t, PRWorkflowFile, "allowed-skips: ", "allowed-skips: format, ")
	require.Len(t, skipped, 1)
	require.Contains(t, skipped[0], "ci-complete allows skipping [format")
}

// @scenario "Every push to main checks formatting"
func TestFormatCheckReportsAPushToMainItMisses(t *testing.T) {
	want := []string{FormatWorkflow + ": must start on every push to main, with no path filter"}
	push := "    branches: [main]\n"
	require.Equal(t, want, formatTree(t, FormatWorkflow, push, push+"    paths: ['apps/**']\n"))
	require.Equal(t, want, formatTree(t, FormatWorkflow, push, "    branches: [release]\n"))
}
