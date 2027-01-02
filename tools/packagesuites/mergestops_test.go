package packagesuites

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// @scenario "A module test that stops merges on a shared table fails the job"
func TestSharedMergeStopsNamesAFileWithoutADatabaseOfItsOwn(t *testing.T) {
	root, _ := workspace(t, map[string]string{
		"modules/a/shared.integration.test.ts":    `await ch.command({ query: "SYSTEM STOP MERGES runs" });`,
		"modules/a/template.integration.test.ts":  "ch.exec({ query: `SYSTEM START TTL MERGES ${TABLE}` });",
		"modules/a/own.integration.test.ts":       `await startOwnTables({}); "SYSTEM STOP MERGES runs"`,
		"modules/a/qualified.integration.test.ts": "ch.exec({ query: `SYSTEM STOP MERGES ${database}.runs` });",
		"modules/a/server.integration.test.ts":    `await startOwnTables({}); "SYSTEM STOP MERGES"`,
		"modules/a/__tests__/runs.fixture.ts":     "ch.exec({ query: `SYSTEM STOP MERGES ${table}` });",
		"modules/a/__tests__/sql.unit.test.ts":    `expect(sql).toBe("SYSTEM STOP MERGES runs");`,
		"packages/b/harness.integration.test.ts":  `"SYSTEM STOP MERGES runs"`,
	})
	files, err := SharedMergeStops(root)
	require.NoError(t, err)
	assert.Equal(t, []string{
		"modules/a/__tests__/runs.fixture.ts",
		"modules/a/server.integration.test.ts",
		"modules/a/shared.integration.test.ts",
		"modules/a/template.integration.test.ts",
	}, files)
	assert.Contains(t, mergeStopLines(files)[2], "::error file=modules/a/shared.integration.test.ts::this file stops merges")
}

// @scenario "A module test that stops merges on a shared table fails the job"
func TestNoModuleTestStopsMergesOnASharedTable(t *testing.T) {
	files, err := SharedMergeStops("../..")
	require.NoError(t, err)
	assert.Empty(t, files)
}
