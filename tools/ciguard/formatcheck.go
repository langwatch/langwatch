package ciguard

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
)

// FormatWorkflow checks the whole repository's formatting. pr.yml calls it
// with no path filter. See specs/ci/format-check.feature.
const FormatWorkflow = ".github/workflows/format-ci.yml"

const (
	formatJob     = "format"
	formatCommand = "pnpm format:check"
)

// runsFormat is the check run as a command of its own, or as an if's condition.
var runsFormat = regexp.MustCompile(`(?m)^\s*(if )?` + formatCommand + `\s*(;|$)`)

// formatProblems reports every way a pull request, a merge queue run or a push
// to main could pass without the format check.
func formatProblems(repoRoot string, pr *prFile) ([]string, error) {
	called, err := loadPRFile(repoRoot, FormatWorkflow)
	if err != nil {
		return nil, err
	}
	problems := calledProblems(FormatWorkflow, called)
	job := pr.Jobs[formatJob]
	if job.Uses != "./"+FormatWorkflow {
		problems = append(problems, fmt.Sprintf("%s: job %s does not call %s", PRWorkflowFile, formatJob, FormatWorkflow))
	}
	if job.If != "" || !job.Needs.IsZero() {
		problems = append(problems, fmt.Sprintf("%s: job %s must have no if and no needs, so nothing can skip it", PRWorkflowFile, formatJob))
	}
	if !needsJob(pr.Jobs["ci-complete"].Needs, formatJob) {
		problems = append(problems, fmt.Sprintf("%s: ci-complete does not need %s", PRWorkflowFile, formatJob))
	}
	if !pushesMainUnfiltered(called) {
		problems = append(problems, FormatWorkflow+": must start on every push to main, with no path filter")
	}

	return append(problems, formatJobProblems(called)...), nil
}

// formatJobProblems wants the check run by a job and a step nothing can skip
// and whose failure fails the workflow.
func formatJobProblems(called *prFile) []string {
	for _, name := range slices.Sorted(maps.Keys(called.Jobs)) {
		job := called.Jobs[name]
		i := slices.IndexFunc(job.Steps, func(step prStep) bool { return runsFormat.MatchString(step.Run) })
		if i >= 0 {
			return formatStepProblems(name, job, job.Steps[i])
		}
	}

	return []string{FormatWorkflow + ": no job runs " + formatCommand}
}

func formatStepProblems(name string, job prJob, step prStep) []string {
	var problems []string
	if job.If != "" || !job.Needs.IsZero() || step.If != "" {
		problems = append(problems, fmt.Sprintf("%s: job %s and its format step must have no if and no needs", FormatWorkflow, name))
	}
	if job.Tolerates != nil || step.Tolerates != nil {
		problems = append(problems, fmt.Sprintf("%s: job %s and its format step must not set continue-on-error", FormatWorkflow, name))
	}

	return problems
}

// pushesMainUnfiltered: the push trigger names main and filters nothing else.
func pushesMainUnfiltered(file *prFile) bool {
	push, _ := file.On["push"].(map[string]any)
	branches, _ := push["branches"].([]any)

	return len(push) == 1 && slices.Contains(branches, any("main"))
}
