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
	} {
		if err := lambdaboot.CheckCoverage(c.budgets, c.built); !errors.Is(err, lambdaboot.ErrBudgets) {
			t.Errorf("%s: want ErrBudgets, got %v", name, err)
		}
	}
}
