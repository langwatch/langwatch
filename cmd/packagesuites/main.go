// Command packagesuites runs every workspace package's own test suite, discovered from pnpm's
// workspace membership, on the CI shard PACKAGE_SUITES_SHARD names.
// Spec: specs/ci/package-suite-integration-lane.feature, specs/ci/browser-test-lane.feature
//
// Usage:
//
//	go run ./cmd/packagesuites          # run this shard's suites
//	go run ./cmd/packagesuites -plan    # print every shard's split, run nothing
//	go run ./cmd/packagesuites -select -graph <nx graph> -changed <file list> -max-shards 8
//	                                    # print the projects and shards a pull request needs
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
	selects := flag.Bool("select", false, "print the projects and shards a pull request needs and run nothing")
	graph := flag.String("graph", "", "with -select: what `nx graph --file` wrote")
	changed := flag.String("changed", "", "with -select: what `git diff --name-only --no-renames` wrote")
	maxShards := flag.Int("max-shards", 1, "with -select: the most shards to use")
	flag.Parse()
	if *selects {
		os.Exit(printSelection(*graph, *changed, *maxShards))
	}
	os.Exit(run(*plan))
}

// no-test: wiring over files and pnpm; tools/packagesuites tests Select and ReadGraph.
func printSelection(graphFile, changedFile string, maxShards int) int {
	outputs, err := selection(graphFile, changedFile, maxShards)
	if err != nil {
		for _, line := range packagesuites.FailureLines(err) {
			fmt.Fprintln(os.Stderr, line)
		}
		return 1
	}
	fmt.Print(outputs)
	return 0
}

func selection(graphFile, changedFile string, maxShards int) (string, error) {
	root, err := ciscan.RepoRoot(".")
	if err != nil {
		return "", err
	}
	changed, err := os.ReadFile(changedFile)
	if err != nil {
		return "", err
	}
	graph, err := packagesuites.ReadGraph(root, graphFile)
	if err != nil {
		return "", err
	}
	inputs := packagesuites.Inputs{Root: root, Env: packagesuites.EnvFromProcess(), ListProjects: listProjects, Out: os.Stderr}
	selected, err := packagesuites.Select(inputs, packagesuites.Change{Graph: graph, Files: packagesuites.ChangedFiles(string(changed)), MaxShards: maxShards})
	if err != nil {
		return "", err
	}
	return selected.Outputs()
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
