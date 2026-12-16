package apipostgres

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

func writeSuites(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range files {
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600))
	}

	return dir
}

// @scenario "An api suite that reads the test database itself is run by the package suites job"
func TestSelectPicksTheSuitesThatReadTheTestDatabase(t *testing.T) {
	dir := writeSuites(t, map[string]string{
		"standing.integration.test.ts": "const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;",
		"links.integration.test.ts":    "const url = process.env.LANGWATCH_TEST_DATABASE_URL;",
		"standing.unit.test.ts":        "const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;",
		"standing.fixture.ts":          "const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;",
	})

	picked, err := Select(dir)

	require.NoError(t, err)
	assert.Equal(t, []string{"links.integration.test.ts", "standing.integration.test.ts"}, picked)
}

// @scenario "An api suite that boots the live stores is left to its own lane"
func TestSelectLeavesTheLiveSuites(t *testing.T) {
	dir := writeSuites(t, map[string]string{
		"live.integration.test.ts":   `import { liveStoresConfigured } from "./api-live.fixture.ts";`,
		"memory.integration.test.ts": "bootInstalledProcess({ stores: memoryStores() });",
	})

	picked, err := Select(dir)

	require.NoError(t, err)
	assert.Empty(t, picked)
}

// @scenario "A live api suite admitted by name is run by the package suites job"
func TestSelectPicksAnAdmittedLiveSuite(t *testing.T) {
	dir := writeSuites(t, map[string]string{
		LiveAdmitted[0]:            `import { liveStoresConfigured } from "./api-live.fixture.ts";`,
		"live.integration.test.ts": `import { liveStoresConfigured } from "./api-live.fixture.ts";`,
	})

	picked, err := Select(dir)

	require.NoError(t, err)
	assert.Equal(t, []string{LiveAdmitted[0]}, picked)
}

func TestSelectOnTheRepositoryPicksTheCredentialStandingSuite(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)

	picked, err := Select(filepath.Join(root, "apps", "api", "src", "__tests__"))

	require.NoError(t, err)
	assert.Contains(t, picked, "credential-standing-removal.integration.test.ts")
	for _, name := range LiveAdmitted {
		assert.Contains(t, picked, name, "an admitted live suite that no longer exists")
	}
}

func TestTallyCountsThePassedTestsOfEachFile(t *testing.T) {
	suites, err := Tally([]byte(`{"testResults":[
		{"name":"/w/apps/api/src/__tests__/a.integration.test.ts","assertionResults":[{"status":"passed"},{"status":"passed"},{"status":"skipped"}]},
		{"name":"/w/apps/api/src/__tests__/b.integration.test.ts","assertionResults":[{"status":"skipped"}]}
	]}`))

	require.NoError(t, err)
	assert.Equal(t, []Suite{
		{Name: "/w/apps/api/src/__tests__/a.integration.test.ts", Passed: 2},
		{Name: "/w/apps/api/src/__tests__/b.integration.test.ts", Passed: 0},
	}, suites)
}

func TestTallyRefusesAReportItCannotRead(t *testing.T) {
	_, err := Tally([]byte("not json"))

	require.Error(t, err)
}

// @scenario "An api Postgres suite that passes no test fails the job"
func TestSilentNamesTheSuitesThatPassedNoTestOrDidNotRun(t *testing.T) {
	picked := []string{"ran.integration.test.ts", "skipped.integration.test.ts", "missing.integration.test.ts"}
	suites := []Suite{
		{Name: "/w/apps/api/src/__tests__/ran.integration.test.ts", Passed: 5},
		{Name: "/w/apps/api/src/__tests__/skipped.integration.test.ts", Passed: 0},
	}

	assert.Equal(t, []string{"skipped.integration.test.ts", "missing.integration.test.ts"}, Silent(picked, suites))
}

// @scenario "The package suites job runs the api's Postgres suites on one shard after the upgrade"
func TestThePackageSuitesJobRunsTheApiPostgresSuitesAfterTheUpgrade(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	workflow, err := ciscan.Load(root, ".github/workflows/langwatch-app-ci.yml")
	require.NoError(t, err)
	steps := workflow.Jobs["package-suites"].Steps

	upgrade := slices.IndexFunc(steps, func(step ciscan.Step) bool {
		return strings.Contains(step.Run, "pnpm task upgrade")
	})
	suites := slices.IndexFunc(steps, func(step ciscan.Step) bool {
		return strings.Contains(step.Run, "go run ./cmd/apipostgressuites")
	})

	require.NotEqual(t, -1, upgrade, "the package suites job runs no upgrade")
	require.NotEqual(t, -1, suites, "the package suites job runs no go run ./cmd/apipostgressuites step")
	assert.Greater(t, suites, upgrade, "the api's Postgres suites run before the upgrade migrated the test database")
	assert.Contains(t, steps[suites].If, "matrix.shard", "the api's Postgres suites run on every shard rather than one")
}
