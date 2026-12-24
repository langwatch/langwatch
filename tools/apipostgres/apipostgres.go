// Package apipostgres picks the api's suites that need only the migrated test Postgres and
// judges their run: a suite that passed no test proved nothing, so it fails the job.
//
// Spec: specs/ci/package-suite-integration-lane.feature
package apipostgres

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// DatabaseVariable is what a suite reads when it opens the test Postgres itself. The live
// suites read the stores through api-live.fixture.ts, which also needs Redis and ClickHouse.
const DatabaseVariable = "process.env.LANGWATCH_TEST_DATABASE_URL"

// LiveAdmitted names the live api suites the package suites job runs too: the job stands up all
// three stores, and each one named here was seen passing there. Any other live suite keeps its
// own lane until it is proven and named.
var LiveAdmitted = []string{
	"staff-access-lease-live.integration.test.ts",
	"trace-share-link-live.integration.test.ts",
}

// suffix names the files that may reach a datastore (testing-rules.md, section 4).
const suffix = ".integration.test.ts"

// Suite is one test file of a vitest run and the tests it passed.
type Suite struct {
	Name   string
	Passed int
}

// Select answers, sorted, the integration suites in dir that read the test database themselves,
// and the live suites admitted by name.
func Select(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var picked []string
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), suffix) {
			continue
		}
		body, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		if err != nil {
			return nil, err
		}
		if strings.Contains(string(body), DatabaseVariable) || slices.Contains(LiveAdmitted, entry.Name()) {
			picked = append(picked, entry.Name())
		}
	}
	slices.Sort(picked)

	return picked, nil
}

type report struct {
	TestResults []struct {
		Name             string `json:"name"`
		AssertionResults []struct {
			Status string `json:"status"`
		} `json:"assertionResults"`
	} `json:"testResults"`
}

// Tally answers each file of a vitest JSON report with the number of tests it passed.
func Tally(raw []byte) ([]Suite, error) {
	var parsed report
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("read the vitest report: %w", err)
	}
	suites := make([]Suite, 0, len(parsed.TestResults))
	for _, result := range parsed.TestResults {
		passed := 0
		for _, assertion := range result.AssertionResults {
			if assertion.Status == "passed" {
				passed++
			}
		}
		suites = append(suites, Suite{Name: result.Name, Passed: passed})
	}

	return suites, nil
}

// Silent answers the picked files that passed no test or are missing from the report.
func Silent(picked []string, suites []Suite) []string {
	var silent []string
	for _, name := range picked {
		if passedOf(name, suites) == 0 {
			silent = append(silent, name)
		}
	}

	return silent
}

// passedOf answers how many tests the report's file of that name passed, zero when absent.
func passedOf(name string, suites []Suite) int {
	for _, suite := range suites {
		if filepath.Base(suite.Name) == name {
			return suite.Passed
		}
	}

	return 0
}
