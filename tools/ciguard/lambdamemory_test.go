package ciguard

import (
	"errors"
	"testing"

	"github.com/langwatch/langwatch/pkg/ciscan"
	"github.com/langwatch/langwatch/tools/lambdaboot"
)

// @scenario "Every evaluator image the publish workflow builds has a budget"
func TestEveryBuiltEvaluatorHasABudget(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	if err != nil {
		t.Fatal(err)
	}
	built, err := builtEvaluators(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(built) < 7 {
		t.Fatalf("read only %v from %s", built, ImagesWorkflow)
	}
	problems, err := LambdaMemoryBudgets(root)
	if err != nil || len(problems) > 0 {
		t.Fatalf("problems %v, err %v", problems, err)
	}
	for name, c := range map[string]struct {
		budgets lambdaboot.Budgets
		built   []string
	}{
		"a built evaluator with no budget":       {lambdaboot.Budgets{"openai": 512}, []string{"openai", "azure"}},
		"a budget for an evaluator not built":    {lambdaboot.Budgets{"openai": 512, "gone": 512}, []string{"openai"}},
		"a budget under Lambda's 128 MB minimum": {lambdaboot.Budgets{"openai": 64}, []string{"openai"}},
		"a budget name the boot matrix drops":    {lambdaboot.Budgets{"Open-AI": 256}, []string{"Open-AI"}},
	} {
		if err := lambdaboot.CheckCoverage(c.budgets, c.built); !errors.Is(err, lambdaboot.ErrBudgets) {
			t.Errorf("%s: want ErrBudgets, got %v", name, err)
		}
	}
}

// @scenario "Every evaluator image the publish workflow builds has a budget"
func TestLangevalsCIBootsEveryBudget(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	if err != nil {
		t.Fatal(err)
	}
	workflow, err := ciscan.Load(root, langevalsWorkflow)
	if err != nil {
		t.Fatal(err)
	}
	if problems := bootListProblems(workflow.Jobs["changes"]); len(problems) > 0 {
		t.Fatalf("problems %v", problems)
	}
	dropping := `echo "evaluators=$(jq -c '[.evaluators | keys[] | select(test("` + lambdaboot.EvaluatorNamePattern + `"))]' f)" >> "$GITHUB_OUTPUT"`
	for name, job := range map[string]ciscan.Job{
		"no budgets step":                       {Steps: []ciscan.Step{{ID: "other", Run: "true"}}},
		"a list that silently drops a budget":   {Steps: []ciscan.Step{{ID: "budgets", Run: dropping}}},
		"a list read with another name pattern": {Steps: []ciscan.Step{{ID: "budgets", Run: `select(test("^[a-z]+$")) ... exit 1`}}},
	} {
		if len(bootListProblems(job)) == 0 {
			t.Errorf("%s: want a problem", name)
		}
	}
}
