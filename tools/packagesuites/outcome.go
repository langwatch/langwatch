package packagesuites

import (
	"fmt"
	"strings"
)

// OutcomeOf is a unit's single verdict from its scripts' exit codes, blamed on the first
// failing script in declared order.
func OutcomeOf(pkg Package, excluded map[string]string, statusOf func(string) int) Outcome {
	if reason, skip := excluded[pkg.Name]; skip {
		return Outcome{Name: pkg.Name, Kind: "skipped", Reason: reason}
	}
	for _, script := range pkg.Scripts {
		if statusOf(script) != 0 {
			return Outcome{Name: pkg.Name, Kind: "failed", FailedScript: script}
		}
	}
	return Outcome{Name: pkg.Name, Kind: "passed"}
}

// ExclusionNotices is one line per excluded package: an exclusion nobody can see reads as never found.
func ExclusionNotices(packages []*Package, excluded map[string]string) []string {
	var lines []string
	for _, pkg := range packages {
		if reason, skip := excluded[pkg.Name]; skip {
			lines = append(lines, fmt.Sprintf("not run: %s — %s", pkg.Name, reason))
		}
	}
	return lines
}

// FailureAnnotations is one annotation per failed package, naming the script it is blamed on.
func FailureAnnotations(outcomes []Outcome) []string {
	var lines []string
	for _, outcome := range outcomes {
		if outcome.Kind == "failed" {
			lines = append(lines, fmt.Sprintf("::error::%s failed (pnpm run %s). Fix it, or add it to .github/package-suites.excluded with a reason.", outcome.Name, outcome.FailedScript))
		}
	}
	return lines
}

func count(outcomes []Outcome, kind string) int {
	n := 0
	for _, outcome := range outcomes {
		if outcome.Kind == kind {
			n++
		}
	}
	return n
}

// Summarize is the markdown summary of a whole run.
func Summarize(outcomes []Outcome) []string {
	lines := []string{
		"### Package suites",
		"",
		"| outcome | count |",
		"| --- | --- |",
		fmt.Sprintf("| passed | %d |", count(outcomes, "passed")),
		fmt.Sprintf("| failed | %d |", count(outcomes, "failed")),
		fmt.Sprintf("| excluded (registered, not run) | %d |", count(outcomes, "skipped")),
	}
	var failed []string
	for _, outcome := range outcomes {
		if outcome.Kind == "failed" {
			failed = append(failed, outcome.Name)
		}
	}
	if len(failed) > 0 {
		lines = append(lines, "", "Failed: "+strings.Join(failed, " "))
	}
	return lines
}
