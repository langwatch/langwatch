// Command ciguard asserts the invariants CI has about itself.
//
// They regress silently, which is why they are asserted rather than reviewed:
// a new job that forgets the sparse-checkout does not fail, it just pulls
// 165 MB of media it never reads, and nobody notices until somebody measures
// a checkout again.
//
// Usage:
//
//	go run ./cmd/ciguard            # from anywhere in the tree
//	go run ./cmd/ciguard -root .    # explicit root
package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/langwatch/langwatch/pkg/ciscan"
	"github.com/langwatch/langwatch/tools/ciguard"
)

type guard struct {
	name string
	run  func(string) ([]string, error)
}

// no-test: wiring over the guards; tools/ciguard tests each one.
func main() {
	root := flag.String("root", "", "repository root (default: nearest ancestor holding go.work)")
	flag.Parse()

	repoRoot := *root
	if repoRoot == "" {
		found, err := ciscan.RepoRoot(".")
		if err != nil {
			fmt.Fprintf(os.Stderr, "ciguard: %v\n", err)
			os.Exit(2)
		}
		repoRoot = found
	}

	guards := []guard{
		{name: "lean-checkout", run: ciguard.LeanCheckout},
		{name: "go-version", run: ciguard.GoVersion},
		{name: "pr-workflow", run: ciguard.PRWorkflow},
		{name: "static-cloud-keys", run: ciguard.StaticCloudKeys},
		{name: "lambda-workdir", run: ciguard.LambdaWorkdir},
		{name: "lambda-extensions", run: ciguard.LambdaExtensions},
		{name: "exec-only-interpreter", run: ciguard.ExecOnlyInterpreter},
		{name: "publish-shape", run: ciguard.PublishShape},
		{name: "ecr-skip-gates", run: ciguard.ECRSkipGates},
		{name: "ecr-dispatch-tags", run: ciguard.ECRDispatchTags},
		{name: "ecr-inputs", run: ciguard.ECRInputs},
		{name: "ecr-inputs-readable", run: ciguard.ECRInputsReadable},
		{name: "transform-cache", run: ciguard.TransformCacheProblems},
		{name: "ffmpeg-cache", run: ciguard.FfmpegCacheProblems},
		{name: "playwright-chromium", run: ciguard.PlaywrightChromiumProblems},
		{name: "apt-ubuntu-sources", run: ciguard.AptUbuntuSourcesProblems},
		{name: "vitest-transform-flag", run: ciguard.UncachedVitestScripts},
		{name: "main-suites", run: ciguard.MainSuites},
		{name: "upgradelab-trigger", run: ciguard.UpgradelabTrigger},
		{name: "push-paths", run: ciguard.PushPaths},
		{name: "lambda-memory-budgets", run: ciguard.LambdaMemoryBudgets},
		{name: "app-ci-datastores", run: ciguard.AppCIDatastores},
		{name: "review-gate", run: ciguard.ReviewGate},
		{name: "helm-subchart-cache", run: ciguard.HelmSubchartCache},
		{name: "container-addresses", run: ciguard.ContainerAddressProblems},
		{name: "docker-hub-mirror", run: ciguard.DockerHubMirrorProblems},
	}

	if failed := runAll(guards, repoRoot); failed {
		fmt.Fprintln(os.Stderr, "\nSee specs/ci/lean-checkout.feature, specs/ci/go-version-consistency.feature, specs/ci/one-pull-request-workflow.feature, specs/ci/no-static-cloud-keys.feature, specs/ci/publish-ecr-images.feature, specs/ci/publish-prerelease-charts-to-ecr.feature and specs/ci/package-suites-transform-cache.feature, specs/ci/path-filters.feature, specs/ci/app-ci-datastores.feature, specs/ci/review-gate.feature, specs/ci/helm-subchart-cache.feature, specs/ci/browser-test-lane.feature, specs/ci/docker-hub-mirror.feature and specs/setup/langevals-lambda-memory.feature")
		os.Exit(1)
	}
}

// runAll reports every guard rather than stopping at the first, so one run
// tells you everything that needs fixing.
func runAll(guards []guard, repoRoot string) bool {
	failed := false
	for _, g := range guards {
		problems, err := g.run(repoRoot)
		if err != nil {
			fmt.Fprintf(os.Stderr, "ciguard: %s: %v\n", g.name, err)
			os.Exit(2)
		}
		if len(problems) == 0 {
			fmt.Printf("✓ %s\n", g.name)

			continue
		}

		failed = true
		fmt.Fprintf(os.Stderr, "✗ %s\n", g.name)
		for _, problem := range problems {
			fmt.Fprintf(os.Stderr, "    %s\n", problem)
		}
	}

	return failed
}
