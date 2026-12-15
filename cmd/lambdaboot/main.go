// Command lambdaboot starts an evaluator's Lambda image under the AWS Lambda runtime
// interface emulator with the memory its function is given, and exits non-zero when
// start-up runs out of memory, leaves less than a sixth free, or the health check fails.
//
// Usage (docker on PATH, the emulator binary downloaded):
//
//	go run ./cmd/lambdaboot -evaluator openai -image langwatch-eval-openai:ci -emulator ./aws-lambda-rie
//
// Spec: specs/setup/langevals-lambda-memory.feature
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/langwatch/langwatch/tools/lambdaboot"
)

// no-test: a thin wrapper over lambdaboot.Boot; tools/lambdaboot tests it and langevals-ci runs this.
func main() {
	evaluator := flag.String("evaluator", "", "evaluator package, as in "+lambdaboot.BudgetsFile)
	image := flag.String("image", "", "the evaluator's Lambda image")
	emulator := flag.String("emulator", "", "path to the aws-lambda-rie binary for this machine")
	budgets := flag.String("budgets", lambdaboot.BudgetsFile, "the evaluator memory budgets")
	flag.Parse()

	report, err := run(lambdaboot.Target{Evaluator: *evaluator, Image: *image, Emulator: *emulator}, *budgets)
	if err != nil {
		fmt.Println("FAIL " + err.Error())
		os.Exit(1)
	}
	fmt.Println("ok   " + report)
}

// run fills the target's budget from the budgets file and boots it.
func run(target lambdaboot.Target, budgetsPath string) (string, error) {
	if target.Evaluator == "" || target.Image == "" || target.Emulator == "" {
		return "", fmt.Errorf("-evaluator, -image and -emulator are all required")
	}
	budgets, err := lambdaboot.ReadBudgets(budgetsPath)
	if err != nil {
		return "", err
	}
	budget, ok := budgets[target.Evaluator]
	if !ok {
		return "", fmt.Errorf("%s has no budget in %s", target.Evaluator, budgetsPath)
	}
	if target.Emulator, err = filepath.Abs(target.Emulator); err != nil {
		return "", err
	}
	target.BudgetMB = budget
	deps := lambdaboot.Deps{Run: lambdaboot.ExecRunner, Invoke: lambdaboot.HTTPInvoke}
	return lambdaboot.Boot(deps, target)
}
