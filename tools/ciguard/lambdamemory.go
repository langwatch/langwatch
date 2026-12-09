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

const lambdasHeredoc = "LAMBDAS=$(cat <<'JSON'"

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
	return problems, nil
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
