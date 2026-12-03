// Command apipostgressuites runs the api's integration suites that read only the test Postgres
// and fails when one of them passed no test. The api is excluded from package-suites because
// test-unit runs its suite, and test-unit starts no datastore.
//
// Usage:
//
//	go run ./cmd/apipostgressuites
//
// Spec: specs/ci/package-suite-integration-lane.feature
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/langwatch/langwatch/tools/apipostgres"
)

// no-test: wiring over tools/apipostgres, whose tests cover the selection, the tally and the verdict.
func main() {
	packageDir := flag.String("package-dir", "apps/api", "the package whose suites run")
	tests := flag.String("tests", "src/__tests__", "the suites' directory, inside the package")
	flag.Parse()

	if err := run(context.Background(), *packageDir, *tests); err != nil {
		fmt.Fprintf(os.Stderr, "::error title=api Postgres suites::%v\n", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, packageDir, tests string) error {
	picked, err := apipostgres.Select(filepath.Join(packageDir, tests))
	if err != nil {
		return err
	}
	if len(picked) == 0 {
		return fmt.Errorf("no suite in %s reads %s", filepath.Join(packageDir, tests), apipostgres.DatabaseVariable)
	}
	reportDir, err := os.MkdirTemp("", "api-postgres-suites")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(reportDir) }()
	report := filepath.Join(reportDir, "report.json")

	if err := vitest(ctx, vitestRun{packageDir: packageDir, tests: tests, report: report, picked: picked}); err != nil {
		return fmt.Errorf("the api's Postgres suites failed: %w", err)
	}

	return judge(report, picked)
}

// vitestRun is one vitest run of the picked files inside the package.
type vitestRun struct {
	packageDir, tests, report string
	picked                    []string
}

// vitest runs the picked files in the package, its output passed through.
func vitest(ctx context.Context, run vitestRun) error {
	args := []string{"exec", "vitest", "run", "--reporter=default", "--reporter=json", "--outputFile.json=" + run.report}
	for _, name := range run.picked {
		args = append(args, filepath.ToSlash(filepath.Join(run.tests, name)))
	}
	command := exec.CommandContext(ctx, "pnpm", args...)
	command.Dir = run.packageDir
	command.Stdout = os.Stdout
	command.Stderr = os.Stderr

	return command.Run()
}

// judge prints each suite's passed count and fails naming any picked suite that proved nothing.
func judge(report string, picked []string) error {
	raw, err := os.ReadFile(report)
	if err != nil {
		return err
	}
	suites, err := apipostgres.Tally(raw)
	if err != nil {
		return err
	}
	for _, suite := range suites {
		fmt.Printf("%s: %d passed\n", filepath.Base(suite.Name), suite.Passed)
	}
	if silent := apipostgres.Silent(picked, suites); len(silent) > 0 {
		return fmt.Errorf("these suites passed no test, so they proved nothing: %v", silent)
	}

	return nil
}
