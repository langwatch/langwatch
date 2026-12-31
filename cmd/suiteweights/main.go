// Command suiteweights rewrites .github/package-suites.weights from the job
// logs of the newest main runs whose package-suites shards all passed, so the
// shard split is refreshed by a command instead of by pasting job summaries.
// It needs an authenticated `gh`.
// Spec: specs/ci/package-suites-weights.feature
//
// Usage:
//
//	go run ./cmd/suiteweights             # the newest 3 green runs
//	go run ./cmd/suiteweights -runs 5
//	go run ./cmd/suiteweights -run 123    # one run, a pull request's too
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/langwatch/langwatch/pkg/ciscan"
	"github.com/langwatch/langwatch/tools/suiteweights"
)

func main() {
	runs := flag.Int("runs", 3, "how many green main runs to take the median over")
	repo := flag.String("repo", "langwatch/langwatch", "the GitHub repository")
	workflow := flag.String("workflow", "langwatch-app-ci.yml", "the workflow holding the package-suites job")
	one := flag.Int64("run", 0, "read this run only, for example a pull request's that ran every suite")
	flag.Parse()
	if *one != 0 {
		*runs = 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	err := run(*runs, suiteweights.GitHub{Ctx: ctx, Repo: *repo, Workflow: *workflow, Run: *one})
	cancel()
	if err != nil {
		fmt.Fprintf(os.Stderr, "suiteweights: %v\n", err)
		os.Exit(1)
	}
}

// no-test: wiring over ciscan.RepoRoot and the file; tools/suiteweights tests each step.
func run(runs int, src suiteweights.Source) error {
	root, err := ciscan.RepoRoot(".")
	if err != nil {
		return err
	}
	ids, older, measured, err := suiteweights.Collect(src, runs)
	if err != nil {
		return err
	}
	path := filepath.Join(root, ".github", "package-suites.weights")
	// Absent on a first run; then every package is weighed from the runs alone.
	committed, _ := os.ReadFile(path)
	previous := suiteweights.ParseWeights(string(committed))
	// Absent when no script is split; then the file names packages only.
	splits, _ := os.ReadFile(filepath.Join(root, ".github", "package-suites.split"))
	split := suiteweights.ParseSplits(string(splits))
	weights := suiteweights.Weights{
		Packages: suiteweights.Weigh(measured, previous),
		Scripts:  suiteweights.ScriptWeights(measured, split),
		Parts:    suiteweights.PartWeights(measured, split),
	}
	content := suiteweights.Render(weights, ids, older)
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil { //nolint:gosec // G306: a checked-in file everyone reads
		return err
	}
	fmt.Printf("wrote %s from runs %v and older runs %v\n", path, ids, older)
	return nil
}
