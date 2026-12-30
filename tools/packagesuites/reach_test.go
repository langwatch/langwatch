package packagesuites

import (
	"io"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const reachNxConfig = `{"namedInputs":{
  "sharedGlobals":["{workspaceRoot}/tsconfig.base.json"],
  "default":["{projectRoot}/**/*","sharedGlobals"],
  "production":["default","!{projectRoot}/**/*.test.{ts,tsx}","!{projectRoot}/**/__tests__/**/*","!{projectRoot}/**/*.md"],
  "runtimeReads":["production"],
  "testReads":[]
}}`

// The app depends on lib, lib on core. Core's tests read a docs page; lib's build reads skills.
const reachGraph = `{"graph":{"nodes":{
  "root":{"data":{"root":".","targets":{}}},
  "@fix/core":{"data":{"root":"packages/core","namedInputs":{"testReads":["{workspaceRoot}/docs/**/*"]},
    "targets":{"test":{"inputs":["default","^runtimeReads","testReads"]},"lint":{"inputs":["{workspaceRoot}/rules/**/*"]}}}},
  "@fix/lib":{"data":{"root":"packages/lib","targets":{"build":{"inputs":["production",{"fileset":"{workspaceRoot}/skills/**/*"},{"env":"X"}]},
    "typecheck:src":{"inputs":["{workspaceRoot}/types/**/*"]}}}},
  "@fix/app":{"data":{"root":"packages/app","targets":{}}},
  "@fix/other":{"data":{"root":"packages/other","targets":{}}}
 },"dependencies":{
  "@fix/app":[{"source":"@fix/app","target":"@fix/lib","type":"static"}],
  "@fix/lib":[{"source":"@fix/lib","target":"@fix/core","type":"static"},{"source":"@fix/lib","target":"npm:zod","type":"static"}]
}}}`

func reachWorkspace(t *testing.T, extra map[string]string) (string, []PnpmProject, *Graph) {
	t.Helper()
	files := map[string]string{
		"nx.json": reachNxConfig, "graph.json": reachGraph, ".github/package-suites.excluded": "# none\n",
		"packages/core/package.json":  `{"scripts":{"test":"vitest run"},"exports":{".":"./src/index.ts"}}`,
		"packages/lib/package.json":   `{"scripts":{"test":"vitest run"},"exports":{"./testing":{"default":"./src/__tests__/testing.ts"}}}`,
		"packages/app/package.json":   manifestTestOnly,
		"packages/other/package.json": manifestTestOnly,
	}
	for name, body := range extra {
		files[name] = body
	}
	root, projects := workspace(t, files)
	graph, err := ReadGraph(root, filepath.Join(root, "graph.json"))
	require.NoError(t, err)
	return root, projects, graph
}

func assertReaches(t *testing.T, changed string, want ...string) {
	t.Helper()
	_, _, graph := reachWorkspace(t, nil)
	reached, known := graph.Reached([]string{changed})
	require.True(t, known, changed)
	assert.ElementsMatch(t, want, sortedNames(reached), changed)
}

// @scenario "A source file reaches its package and every dependant"
func TestASourceFileReachesEveryDependant(t *testing.T) {
	assertReaches(t, "packages/core/src/index.ts", "@fix/core", "@fix/lib", "@fix/app")
	assertReaches(t, "packages/core/package.json", "@fix/core", "@fix/lib", "@fix/app")
	assertReaches(t, "packages/app/src/index.ts", "@fix/app")
}

// @scenario "A test file reaches its own package only"
func TestATestFileReachesItsOwnPackage(t *testing.T) {
	assertReaches(t, "packages/core/src/__tests__/a.test.ts", "@fix/core")
	assertReaches(t, "packages/core/README.md", "@fix/core")
	_, _, graph := reachWorkspace(t, nil)
	reached, known := graph.Reached([]string{"packages/core/src/a.test.ts", "packages/core/src/a.ts"})
	require.True(t, known)
	assert.Equal(t, []string{"@fix/app", "@fix/core", "@fix/lib"}, sortedNames(reached), "a source file after a test file still spreads")
}

// @scenario "A file another package's tests read reaches that package only"
func TestAFileTestsReadReachesTheReader(t *testing.T) {
	assertReaches(t, "docs/platform/page.mdx", "@fix/core")
	assertReaches(t, "specs/a.feature")
}

// @scenario "Exported test support reaches the dependants that import it"
func TestExportedTestSupportReachesDependants(t *testing.T) {
	assertReaches(t, "packages/lib/src/__tests__/support/rows.ts", "@fix/lib", "@fix/app")
	assertReaches(t, "packages/lib/src/__tests__/a.test.ts", "@fix/lib")
	assertReaches(t, "packages/core/src/__tests__/support/rows.ts", "@fix/core")
}

// @scenario "Test support behind a testing entry reaches the dependants that import it"
func TestSupportBehindATestingEntryReachesDependants(t *testing.T) {
	_, _, graph := reachWorkspace(t, map[string]string{
		"packages/core/package.json": `{"scripts":{"test":"vitest run"},"exports":{"./testing":{"default":"./src/testing.ts"}}}`,
	})
	reached, known := graph.Reached([]string{"packages/core/src/__tests__/support/rows.ts"})
	require.True(t, known)
	assert.ElementsMatch(t, []string{"@fix/core", "@fix/lib", "@fix/app"}, sortedNames(reached))
}

// @scenario "An input of a target that writes code reaches the dependants"
func TestABuildInputReachesDependants(t *testing.T) {
	assertReaches(t, "skills/a/SKILL.md", "@fix/lib", "@fix/app")
	assertReaches(t, "rules/a.mjs")
	assertReaches(t, "types/a.d.ts")
}

func selectFor(t *testing.T, only string, changed []string, extra map[string]string) (Selection, error) {
	t.Helper()
	root, projects, graph := reachWorkspace(t, extra)
	in := Inputs{Root: root, Env: Env{Only: only, Concurrency: "2"}, Out: io.Discard, ListProjects: func() ([]PnpmProject, error) { return projects, nil }}
	return Select(in, Change{Graph: graph, Files: changed, MaxShards: 8})
}

const reachAll = `["@fix/core","@fix/lib","@fix/app","@fix/other","root"]`

// @scenario "A change only Nx can place keeps Nx's whole list"
func TestAChangeOnlyNxCanPlaceKeepsItsList(t *testing.T) {
	for _, file := range []string{"pnpm-lock.yaml", "package.json", "patches/vitest@5.patch", "tsconfig.base.json", "packages/gone/package.json"} {
		selection, err := selectFor(t, reachAll, []string{"docs/a.mdx", file}, nil)
		require.NoError(t, err, file)
		assert.Equal(t, []string{"@fix/app", "@fix/core", "@fix/lib", "@fix/other", "root"}, selection.Projects, file)
	}
}

// @scenario "The selection never adds a package Nx did not list"
func TestTheSelectionNeverAddsAPackage(t *testing.T) {
	selection, err := selectFor(t, `["@fix/core","@fix/other"]`, []string{"packages/core/src/a.ts"}, nil)
	require.NoError(t, err)
	assert.Equal(t, []string{"@fix/core"}, selection.Projects)
	_, err = selectFor(t, "", nil, nil)
	require.Error(t, err, "without a list there is nothing to narrow")
}

// @scenario "A few light packages run on one shard"
func TestAFewLightPackagesRunOnOneShard(t *testing.T) {
	selection, err := selectFor(t, reachAll, []string{"docs/a.mdx"}, nil)
	require.NoError(t, err)
	outputs, err := selection.Outputs()
	require.NoError(t, err)
	assert.Equal(t, "projects=[\"@fix/core\"]\nshards=[1]\n", outputs)

	nothing, err := selectFor(t, reachAll, []string{"specs/a.feature"}, nil)
	require.NoError(t, err)
	outputs, err = nothing.Outputs()
	require.NoError(t, err)
	assert.Equal(t, "projects=[]\nshards=[1]\n", outputs, "shard 1 still runs its other checks")
}

// @scenario "Fewer shards never end later than the full count would"
func TestShardsAreTheFewestThatEndNoLater(t *testing.T) {
	for name, c := range map[string]struct {
		weights string
		want    int
	}{
		"one suite longer than the rest": {"@fix/core 900\n@fix/lib 400\n@fix/app 300\n", 2},
		"four long suites":               {"@fix/core 900\n@fix/lib 800\n@fix/app 700\n@fix/other 600\n", 4},
		"all under seven minutes":        {"@fix/core 200\n@fix/lib 110\n@fix/app 60\n", 1},
	} {
		selection, err := selectFor(t, reachAll, []string{"pnpm-lock.yaml"}, map[string]string{".github/package-suites.weights": c.weights})
		require.NoError(t, err, name)
		assert.Len(t, selection.Shards, c.want, name)
	}
}

func TestReadGraphRefusesAGraphItCannotUse(t *testing.T) {
	root, _ := workspace(t, map[string]string{"nx.json": reachNxConfig, "empty.json": `{"graph":{}}`, "bad.json": "no", "good.json": reachGraph})
	for _, file := range []string{"empty.json", "bad.json", "missing.json"} {
		_, err := ReadGraph(root, filepath.Join(root, file))
		require.Error(t, err, file)
	}
	bare, _ := workspace(t, map[string]string{"nx.json": `{}`, "good.json": reachGraph})
	_, err := ReadGraph(bare, filepath.Join(bare, "good.json"))
	require.Error(t, err)
}

func TestChangedFilesAreOnePerLine(t *testing.T) {
	assert.Equal(t, []string{"a b.ts", "c.ts"}, ChangedFiles("a b.ts\nc.ts\n"))
}
