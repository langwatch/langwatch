package ciguard

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

const goodHelmSubchartAction = `runs:
  using: composite
  steps:
    - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
      with:
        path: ~/.cache/langwatch/helm-subcharts
        key: helm-subcharts-${{ runner.os }}-${{ hashFiles('charts/langwatch/Chart.yaml') }}
`

const goodChartJob = `jobs:
  suites:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-go@b7ad1dad31e06c5925ef5d2fc7ad053ef454303e # v7.0.0
      - uses: ./.github/actions/helm-subchart-cache
      - run: pnpm exec nx run chart-langwatch:helm:deps
`

func helmSubchartProblems(t *testing.T, action string, workflows map[string]string) []string {
	t.Helper()
	root := t.TempDir()
	files := map[string]string{helmSubchartAction: action}
	for name, body := range workflows {
		files[filepath.Join(ciscan.WorkflowDir, name)] = body
	}
	for path, body := range files {
		full := filepath.Join(root, path)
		require.NoError(t, os.MkdirAll(filepath.Dir(full), 0o750))
		require.NoError(t, os.WriteFile(full, []byte(body), 0o600))
	}
	problems, err := HelmSubchartCache(root)
	require.NoError(t, err)
	return problems
}

// @scenario "Every CI job that builds the chart dependencies restores the cache"
func TestHelmSubchartCacheHoldsOnThisRepository(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)

	problems, err := HelmSubchartCache(root)

	require.NoError(t, err)
	assert.Empty(t, problems)
}

// @scenario "Every CI job that builds the chart dependencies restores the cache"
func TestHelmSubchartCacheAcceptsAJobThatRestoresTheCache(t *testing.T) {
	assert.Empty(t, helmSubchartProblems(t, goodHelmSubchartAction, map[string]string{"ci.yml": goodChartJob}))
}

// @scenario "Every CI job that builds the chart dependencies restores the cache"
func TestHelmSubchartCacheReportsAJobWithoutTheCacheOrGo(t *testing.T) {
	job := `jobs:
  suites:
    steps:
      - run: pnpm exec nx run-many -t helm:deps helm:lint
`
	problems := helmSubchartProblems(t, goodHelmSubchartAction, map[string]string{"ci.yml": job})

	require.Len(t, problems, 2)
	assert.Contains(t, problems[0], "without ./.github/actions/helm-subchart-cache")
	assert.Contains(t, problems[1], "without actions/setup-go")
}

// @scenario "Every CI job that builds the chart dependencies restores the cache"
func TestHelmSubchartCacheReportsADirectHelmBuildOfTheChart(t *testing.T) {
	job := `jobs:
  helm:
    steps:
      - working-directory: charts/langwatch
        run: helm dependency update
      - run: helm dependency build charts/langwatch
      - working-directory: charts/gateway
        run: helm dependency build .
      - working-directory: ./charts/langwatch/
        run: helm dependency build .
`
	problems := helmSubchartProblems(t, goodHelmSubchartAction, map[string]string{"ci.yml": job, "release-langwatch-chart.yml": job})

	require.Len(t, problems, 3, "the release workflow and the leaf chart are exempt")
	assert.Contains(t, problems[0], "step 1: runs helm dependency build on charts/langwatch")
	assert.Contains(t, problems[1], "step 2: runs helm dependency build on charts/langwatch")
	assert.Contains(t, problems[2], "step 4: runs helm dependency build on charts/langwatch")
}

// @scenario "Every CI job that builds the chart dependencies restores the cache"
func TestHelmSubchartCacheReportsAnUnpinnedOrMiskeyedCache(t *testing.T) {
	action := `runs:
  using: composite
  steps:
    - uses: actions/cache@v4
      with:
        path: ~/.cache/helm
        key: helm-subcharts-${{ runner.os }}
`
	problems := helmSubchartProblems(t, action, map[string]string{"ci.yml": goodChartJob})

	require.Len(t, problems, 3)
	assert.Contains(t, problems[0], "not pinned to a full commit SHA")
	assert.Contains(t, problems[1], "cache path")
	assert.Contains(t, problems[2], "does not name hashFiles('charts/langwatch/Chart.yaml')")
}
