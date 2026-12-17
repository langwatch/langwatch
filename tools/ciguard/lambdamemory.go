package ciguard

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/langwatch/langwatch/pkg/ciscan"
	"github.com/langwatch/langwatch/tools/lambdaboot"
)

// Spec: specs/setup/langevals-lambda-memory.feature

const (
	lambdasHeredoc    = "LAMBDAS=$(cat <<'JSON'"
	langevalsWorkflow = ".github/workflows/langevals-ci.yml"
)

// LambdaMemoryBudgets checks that every evaluator publish-docker-ecr.yml builds a
// Lambda image for, and only those, has a memory budget langevals-ci boots it under.
func LambdaMemoryBudgets(root string) ([]string, error) {
	built, err := builtEvaluators(root)
	if err != nil {
		return nil, err
	}
	budgets, err := lambdaboot.ReadBudgets(filepath.Join(root, lambdaboot.BudgetsFile))
	if err != nil {
		return nil, err
	}
	var problems []string
	if coverage := lambdaboot.CheckCoverage(budgets, built); coverage != nil {
		problems = append(problems, coverage.Error())
	}
	ci, err := ciscan.Load(root, langevalsWorkflow)
	if err != nil {
		return nil, err
	}
	return append(problems, bootListProblems(ci.Jobs["changes"])...), nil
}

// bootListProblems checks the changes job's budgets step, which lists the evaluators
// lambda-boot starts: it keeps the names CheckCoverage allows and fails on any it drops.
func bootListProblems(changes ciscan.Job) []string {
	for i := range changes.Steps {
		step := &changes.Steps[i]
		if step.ID != "budgets" {
			continue
		}
		var problems []string
		if !strings.Contains(step.Run, `test("`+lambdaboot.EvaluatorNamePattern+`")`) {
			problems = append(problems, fmt.Sprintf("%s: the budgets step must keep names matching %s", langevalsWorkflow, lambdaboot.EvaluatorNamePattern))
		}
		if !strings.Contains(step.Run, "exit 1") {
			problems = append(problems, langevalsWorkflow+": the budgets step must fail when it drops a budget, not boot fewer evaluators")
		}
		return problems
	}
	return []string{langevalsWorkflow + ": the changes job has no budgets step listing the evaluators lambda-boot starts"}
}

// builtEvaluators reads the LAMBDAS table of publish-docker-ecr.yml's changes job:
// every row with an evaluator is one evaluator Lambda image.
func builtEvaluators(root string) ([]string, error) {
	workflow, err := ciscan.Load(root, ImagesWorkflow)
	if err != nil {
		return nil, err
	}
	changes := workflow.Jobs["changes"]
	for i := range changes.Steps {
		if table, ok := heredoc(changes.Steps[i].Run, lambdasHeredoc); ok {
			return evaluatorsOf(table)
		}
	}
	return nil, fmt.Errorf("%s: no %s table in the changes job", ImagesWorkflow, lambdasHeredoc)
}

func evaluatorsOf(table string) ([]string, error) {
	var rows []struct {
		Evaluator string `json:"evaluator"`
	}
	if err := json.Unmarshal([]byte(table), &rows); err != nil {
		return nil, fmt.Errorf("%s: the LAMBDAS table: %w", ImagesWorkflow, err)
	}
	var built []string
	for _, row := range rows {
		if row.Evaluator != "" {
			built = append(built, row.Evaluator)
		}
	}
	return built, nil
}

// heredoc answers the lines between opener and the line holding only its JSON
// terminator.
func heredoc(run, opener string) (string, bool) {
	_, rest, found := strings.Cut(run, opener+"\n")
	if !found {
		return "", false
	}
	var body []string
	for _, line := range strings.Split(rest, "\n") {
		if strings.TrimSpace(line) == "JSON" {
			return strings.Join(body, "\n"), true
		}
		body = append(body, line)
	}
	return "", false
}
