// Command packagesuites runs every workspace package's own test suite, discovered from pnpm's
// workspace membership, on the CI shard PACKAGE_SUITES_SHARD names.
// Spec: specs/ci/package-suite-integration-lane.feature, specs/ci/browser-test-lane.feature
//
// Usage:
//
//	go run ./cmd/packagesuites          # run this shard's suites
//	go run ./cmd/packagesuites -plan    # print every shard's split, run nothing
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"syscall"

	"github.com/langwatch/langwatch/pkg/ciscan"
	"github.com/langwatch/langwatch/tools/packagesuites"
)

func main() {
	plan := flag.Bool("plan", false, "print every shard's split and run nothing")
	flag.Parse()
	os.Exit(run(*plan))
}

// no-test: wiring over the process, pnpm and signals; tools/packagesuites tests each step.
func run(planOnly bool) int {
	root, err := ciscan.RepoRoot(".")
	if err != nil {
		fmt.Fprintf(os.Stderr, "::error::%v\n", err)
		return 1
	}
	env := packagesuites.EnvFromProcess()
	plan, err := packagesuites.Prepare(packagesuites.Inputs{Root: root, Env: env, ListProjects: listProjects, Out: os.Stdout})
	if err != nil {
		for _, line := range packagesuites.FailureLines(err) {
			fmt.Fprintln(os.Stderr, line)
		}
		return 1
	}
	if planOnly {
		packagesuites.PrintPlan(plan, os.Stdout)
		return 0
	}
	runner := packagesuites.NewRunner(plan, os.Stdout)
	if !runner.Live {
		flushOnSignal(runner)
	}
	return packagesuites.Execute(plan, packagesuites.Execution{
		Env: env, Spawn: packagesuites.PnpmSpawn, Cores: runtime.NumCPU(),
		Out: os.Stdout, ErrOut: os.Stderr, Runner: runner,
	})
}

// flushOnSignal prints what the unfinished suites said before a cancelled run exits.
func flushOnSignal(runner *packagesuites.Runner) {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-signals
		runner.FlushUnfinished()
		os.Exit(1)
	}()
}

func listProjects() ([]packagesuites.PnpmProject, error) {
	out, err := exec.CommandContext(context.Background(), "pnpm", "list", "--recursive", "--depth", "-1", "--json").Output()
	if err != nil {
		return nil, err
	}
	var projects []packagesuites.PnpmProject
	if err := json.Unmarshal(out, &projects); err != nil {
		return nil, err
	}
	return projects, nil
}
