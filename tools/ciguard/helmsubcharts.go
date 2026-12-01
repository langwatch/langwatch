package ciguard

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// Spec: specs/ci/helm-subchart-cache.feature

const (
	helmSubchartAction = ".github/actions/helm-subchart-cache/action.yml"
	helmSubchartUses   = "./.github/actions/helm-subchart-cache"
	helmSubchartPath   = "~/.cache/langwatch/helm-subcharts"
	helmSubchartKey    = "hashFiles('charts/langwatch/Chart.yaml')"
)

var (
	// chartDepsRun matches a step that builds the umbrella chart's dependencies through cmd/chartdeps.
	chartDepsRun = regexp.MustCompile(`helm:deps|cmd/chartdeps`)
	rawHelmDeps  = regexp.MustCompile(`helm dependency (build|update)`)
)

// helmSubchartExempt are the release workflows, which package the chart from
// a fresh resolve of its dependencies.
var helmSubchartExempt = []string{
	".github/workflows/prerelease-charts-oci.yml",
	".github/workflows/release-langwatch-chart.yml",
}

// HelmSubchartCache checks that every job building the langwatch chart's
// dependencies restores the subchart cache and sets up Go first, that none
// calls helm dependency build on the umbrella directly, and that the cache
// action keys on Chart.yaml with a pinned actions/cache.
func HelmSubchartCache(root string) ([]string, error) {
	problems, err := helmSubchartActionProblems(root)
	if err != nil {
		return nil, err
	}
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	for _, workflow := range workflows {
		if slices.Contains(helmSubchartExempt, workflow.Path) {
			continue
		}
		for _, name := range workflow.JobNames() {
			problems = append(problems, helmSubchartJobProblems(workflow.Path, name, workflow.Jobs[name].Steps)...)
		}
	}
	return problems, nil
}

func helmSubchartJobProblems(path, job string, steps []ciscan.Step) []string {
	var problems []string
	for i := range steps {
		step := &steps[i]
		where := fmt.Sprintf("%s job %q step %d", path, job, i+1)
		if rawUmbrellaBuild(step) {
			problems = append(problems, where+": runs helm dependency build on charts/langwatch; use go run ./cmd/chartdeps, which reads the subchart cache")
		}
		if !chartDepsRun.MatchString(step.Run) {
			continue
		}
		earlier := steps[:i]
		if !slices.ContainsFunc(earlier, func(s ciscan.Step) bool { return s.Uses == helmSubchartUses }) {
			problems = append(problems, where+": builds chart dependencies without "+helmSubchartUses+" before it, so every run downloads the subcharts")
		}
		if !slices.ContainsFunc(earlier, func(s ciscan.Step) bool { return strings.HasPrefix(s.Uses, "actions/setup-go@") }) {
			problems = append(problems, where+": builds chart dependencies without actions/setup-go before it; cmd/chartdeps needs the go.work toolchain")
		}
	}
	return problems
}

func rawUmbrellaBuild(step *ciscan.Step) bool {
	if !rawHelmDeps.MatchString(step.Run) {
		return false
	}
	return strings.TrimSuffix(step.WorkingDirectory, "/") == "charts/langwatch" || strings.Contains(step.Run, "charts/langwatch")
}

func helmSubchartActionProblems(root string) ([]string, error) {
	raw, err := os.ReadFile(filepath.Join(root, helmSubchartAction))
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", helmSubchartAction, err)
	}
	var action struct {
		Runs struct {
			Steps []ciscan.Step `yaml:"steps"`
		} `yaml:"runs"`
	}
	if err := yaml.Unmarshal(raw, &action); err != nil {
		return nil, fmt.Errorf("parse %s: %w", helmSubchartAction, err)
	}
	i := slices.IndexFunc(action.Runs.Steps, func(s ciscan.Step) bool { return strings.HasPrefix(s.Uses, "actions/cache@") })
	if i == -1 {
		return []string{helmSubchartAction + ": no actions/cache step"}, nil
	}
	return helmSubchartCacheStepProblems(action.Runs.Steps[i]), nil
}

func helmSubchartCacheStepProblems(step ciscan.Step) []string {
	var problems []string
	if !fullSHAPattern.MatchString(strings.TrimPrefix(step.Uses, "actions/cache@")) {
		problems = append(problems, fmt.Sprintf("%s: %q is not pinned to a full commit SHA", helmSubchartAction, step.Uses))
	}
	if got, _ := step.With["path"].(string); got != helmSubchartPath {
		problems = append(problems, fmt.Sprintf("%s: cache path is %q, want %q, the directory cmd/chartdeps reads", helmSubchartAction, got, helmSubchartPath))
	}
	if got, _ := step.With["key"].(string); !strings.Contains(got, helmSubchartKey) {
		problems = append(problems, fmt.Sprintf("%s: cache key %q does not name %s, so a dependency bump would not save a new entry", helmSubchartAction, got, helmSubchartKey))
	}
	return problems
}
