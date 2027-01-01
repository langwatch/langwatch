package packagesuites

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// workspace writes files under a new root and lists every packages/<name> as a project.
func workspace(t *testing.T, files map[string]string) (string, []PnpmProject) {
	t.Helper()
	root := t.TempDir()
	projects := []PnpmProject{{Name: "root", Path: root}}
	for name, body := range files {
		file := filepath.Join(root, filepath.FromSlash(name))
		require.NoError(t, os.MkdirAll(filepath.Dir(file), 0o750))
		require.NoError(t, os.WriteFile(file, []byte(body), 0o600))
		if dir, ok := strings.CutSuffix(name, "/package.json"); ok {
			projects = append(projects, PnpmProject{Name: "@fix/" + filepath.Base(dir), Path: filepath.Dir(file)})
		}
	}
	return root, projects
}

func unrunIn(t *testing.T, files map[string]string) []string {
	t.Helper()
	root, projects := workspace(t, files)
	unrun, err := Unrun(projects, root)
	require.NoError(t, err)
	return unrun
}

const (
	manifestTestOnly = `{"scripts":{"test":"vitest run"}}`
	manifestBoth     = `{"scripts":{"test":"vitest run","test:integration":"vitest run --config vitest.integration.config.ts"}}`
	unitConfig       = `export default defineConfig({ test: {
  // a "/* glob */" in a comment is not one
  exclude: [...configDefaults.exclude, "src/**/*.integration.test.ts"],
} });`
	integrationConfig = `export default defineConfig({ test: { include: ["src/**/*.integration.test.ts"] } });`
)

// @scenario "An integration test file no CI script collects fails the job"
func TestUnrunNamesAFileTheOnlyLaneExcludes(t *testing.T) {
	assert.Equal(t, []string{"packages/a/src/x.integration.test.ts"}, unrunIn(t, map[string]string{
		"packages/a/package.json":              manifestTestOnly,
		"packages/a/vitest.config.ts":          unitConfig,
		"packages/a/src/x.integration.test.ts": "",
		"packages/a/src/x.unit.test.ts":        "",
	}))
}

func TestUnrunIsEmptyOnceALaneCollectsTheFile(t *testing.T) {
	assert.Empty(t, unrunIn(t, map[string]string{
		"packages/a/package.json":                 manifestBoth,
		"packages/a/vitest.config.ts":             unitConfig,
		"packages/a/vitest.integration.config.ts": integrationConfig,
		"packages/a/src/x.integration.test.ts":    "",
	}))
}

func TestUnrunReadsEachWayALaneCanMissAFile(t *testing.T) {
	file := "packages/a/src/deep/x.integration.test.ts"
	cases := map[string]struct {
		manifest, config string
		runs             bool
	}{
		"a bare vitest run collects everything":        {manifestTestOnly, "", true},
		"an --exclude on the script leaves it out":     {`{"scripts":{"test":"vitest run --exclude '**/*.integration.test.ts'"}}`, "", false},
		"a name filter that matches picks it":          {`{"scripts":{"test:integration":"vitest run .integration.test.ts"}}`, "", true},
		"a name filter that does not match skips it":   {`{"scripts":{"test:integration":"vitest run src/other"}}`, "", false},
		"an include without it leaves it out":          {manifestTestOnly, `{ include: ["src/**/*.unit.test.ts"] }`, false},
		"a brace include matches":                      {manifestTestOnly, `{ include: ["src/**/*.test.{ts,tsx}"] }`, true},
		"a negated include leaves it out":              {manifestTestOnly, `{ include: ["src/**/*.test.ts", "!src/**/*.integration.test.ts"] }`, false},
		"an include held in a variable proves nothing": {manifestTestOnly, "{ include: files }", false},
		"the module builder keeps vitest's default":    {manifestTestOnly, "defineModuleVitestConfig({ kind: 'node' })", true},
		"the browser builder collects its own files":   {manifestTestOnly, "defineBrowserVitestConfig()", false},
		"an unknown builder proves nothing":            {manifestTestOnly, "defineOtherVitestConfig()", false},
		"a builder of another name proves nothing":     {manifestTestOnly, "export default makeBrowserConfig();", false},
		"an exported variable proves nothing":          {manifestTestOnly, "export default config;", false},
		"an exported object keeps vitest's default":    {manifestTestOnly, "export default { test: {} };", true},
		"a merge of known builders keeps the default":  {manifestTestOnly, "export default mergeConfig(defineConfig({}), { test: moduleVitestTestOptions({}) });", true},
		"a dependency include is not a file glob":      {manifestTestOnly, `{ optimizeDeps: { include: ["react"] } }`, true},
		"an exclude held in a variable proves nothing": {manifestTestOnly, "{ exclude: files }", false},
		"an unknown list in an exclude proves nothing": {manifestTestOnly, "{ exclude: [...configDefaults.exclude, ...files] }", false},
		"a shorthand exclude proves nothing":           {manifestTestOnly, "{ exclude, pool: 'forks' }", false},
		"the package's repo scans are run elsewhere":   {manifestTestOnly, "{ exclude: [...configDefaults.exclude, ...repoScans] }", true},
		"a coverage list is not a file list":           {manifestTestOnly, `{ include: ["src/**/*.unit.test.ts"], coverage: { include: ["src/**/*.ts"], x: {} } }`, false},
		"a scanned folder proves nothing":              {manifestTestOnly, `{ dir: "src/other" }`, false},
		"a test name filter proves nothing":            {`{"scripts":{"test":"vitest run -t one"}}`, "", false},
		"a second integration script counts":           {`{"scripts":{"test:integration:cap":"vitest run src/deep"}}`, "", true},
		"a script CI never runs does not count":        {`{"scripts":{"test:live":"vitest run"}}`, "", false},
		"no script at all":                             {`{"scripts":{}}`, "", false},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			files := map[string]string{"packages/a/package.json": c.manifest, file: ""}
			if c.config != "" {
				files["packages/a/vitest.config.ts"] = c.config
			}
			unrun := unrunIn(t, files)
			assert.Equal(t, !c.runs, slices.Contains(unrun, file))
		})
	}
}

// @scenario "An integration test file no CI script collects fails the job"
func TestUnrunDoesNotCountTheBrowserLane(t *testing.T) {
	assert.Equal(t, []string{"packages/a/src/x.integration.test.ts"}, unrunIn(t, map[string]string{
		"packages/a/package.json":              `{"scripts":{"test":"vitest run","test:browser":"playwright install chromium && vitest run --config vitest.browser.config.ts"}}`,
		"packages/a/vitest.config.ts":          unitConfig,
		"packages/a/vitest.browser.config.ts":  "export default defineBrowserVitestConfig();",
		"packages/a/src/x.integration.test.ts": "",
	}))
}

// @scenario "A registered script its workflow does not run fails the job"
func TestUnrunElsewhereNamesTheScriptItsWorkflowDoesNotRun(t *testing.T) {
	root, projects := workspace(t, map[string]string{
		"packages/a/package.json":   manifestBoth,
		"packages/b/package.json":   manifestTestOnly,
		".github/workflows/own.yml": "jobs:\n  t:\n    steps:\n      - run: pnpm --filter @fix/a run test\n",
		".github/workflows/app.yml": "jobs:\n  t:\n    steps:\n      - run: pnpm exec vitest run\n        working-directory: packages/b\n",
	})
	discovered, err := Discover(projects, root)
	require.NoError(t, err)
	lines := UnrunElsewhere([]RegisterEntry{
		{Name: "@fix/a", Scripts: []string{"test", "test:integration"}, Reason: "own.yml runs them"},
		{Name: "@fix/b", Scripts: []string{"test"}, Reason: "app.yml runs it"},
		{Name: "@fix/c", Scripts: []string{"test"}, Reason: "some other job"},
		{Name: "@fix/d", Scripts: []string{"test"}, Reason: "gone.yml runs it"},
	}, discovered, root)
	require.Len(t, lines, 3)
	assert.Contains(t, lines[0], "own.yml has no step that runs 'test:integration' of @fix/a")
	assert.Contains(t, lines[1], "'@fix/c' names no workflow file")
	assert.Contains(t, lines[2], "gone.yml, which cannot be read")
}

// @scenario "A registered script its workflow does not run fails the job"
func TestUnrunElsewhereWantsAStepOfThePackageItself(t *testing.T) {
	const (
		matrixRun = "pnpm --filter @fix/${{ matrix.app }} exec vitest run"
		fromJSON  = `${{ fromJSON(needs.x.outputs.apps || '["a"]') }}`
	)
	job := func(head, step string) string {
		return "jobs:\n  t:\n" + head + "    steps:\n      - run: " + step + "\n"
	}
	matrix := func(apps string) string { return "    strategy:\n      matrix:\n        app: " + apps + "\n" }
	include := func(app string) string {
		return "    strategy:\n      matrix:\n        include:\n          - os: linux\n            app: " + app + "\n"
	}
	for name, c := range map[string]struct {
		workflow string
		runs     bool
	}{
		"another package's filter":         {job("", "pnpm --filter @fix/b test"), false},
		"no filter and no folder":          {job("", "pnpm test"), false},
		"another package's folder":         {job("", "pnpm test\n        working-directory: packages/b"), false},
		"its filter on a build":            {job("", "pnpm --filter @fix/a build && pnpm --filter @fix/b test"), false},
		"its filter":                       {job("", "pnpm --filter=@fix/a run test"), true},
		"its folder":                       {job("", "pnpm test\n        working-directory: ./packages/a"), true},
		"the job's folder":                 {job("    defaults:\n      run:\n        working-directory: packages/a\n", "pnpm test"), true},
		"a matrix naming it":               {job(matrix("[b, a]"), matrixRun), true},
		"a matrix expression":              {job(matrix(fromJSON), matrixRun), true},
		"a matrix without it":              {job(matrix("[b, c]"), matrixRun), false},
		"a matrix row naming it":           {job(include("a"), matrixRun), true},
		"no matrix row naming it":          {job(include("b"), matrixRun), false},
		"its vitest with options":          {job("", "pnpm --filter @fix/a exec vitest run $COV --reporter=json --outputFile=out/a.json"), true},
		"one file of its suite":            {job("", "pnpm exec vitest run src/x.test.ts\n        working-directory: packages/a"), false},
		"one folder of its suite":          {job("", "pnpm exec vitest run src\n        working-directory: packages/a"), false},
		"a file after its options":         {job("", "pnpm --filter @fix/a exec vitest run --bail 1 src/x.test.ts"), false},
		"its script on one file":           {job("", "pnpm --filter @fix/a test src/x.test.ts"), false},
		"an inline config":                 {job("", "pnpm --filter @fix/a exec vitest run --config=config/unit.config.ts"), true},
		"a separate config":                {job("", "pnpm --filter @fix/a exec vitest run --config config/unit.config.ts"), true},
		"a short config option":            {job("", "pnpm --filter @fix/a test -c config/unit.config.ts"), true},
		"a separate output file":           {job("", "pnpm --filter @fix/a exec vitest run --reporter json --outputFile out/a.json"), true},
		"a dotted output file":             {job("", "pnpm --filter @fix/a exec vitest run --outputFile.json out/a.json --bail 1"), true},
		"a filter after its name":          {job("", "pnpm test --filter @fix/a"), true},
		"a file after a config":            {job("", "pnpm --filter @fix/a exec vitest run --config config/unit.config.ts src/x.test.ts"), false},
		"a folder after a config":          {job("", "pnpm --filter @fix/a exec vitest run --config config/unit.config.ts src"), false},
		"a folder after an inline":         {job("", "pnpm --filter @fix/a exec vitest run --outputFile=out/a.json src"), false},
		"a file after coverage":            {job("", "pnpm --filter @fix/a exec vitest run --coverage src/x.test.ts"), false},
		"an excluded test pattern":         {job("", "pnpm --filter @fix/a test --exclude '**/*.integration.test.ts'"), false},
		"an inline exclusion":              {job("", "pnpm --filter @fix/a test --exclude=src/x.test.ts"), false},
		"a file after redirection":         {job("", "pnpm --filter @fix/a test > out/a.log src/x.test.ts"), false},
		"a file after compact redirection": {job("", "pnpm --filter @fix/a test 2>>out/a.log src/x.test.ts"), false},
		"a file after fd duplication":      {job("", "pnpm --filter @fix/a test 2>&1 src/x.test.ts"), false},
		"plain redirection":                {job("", "pnpm --filter @fix/a test > out/a.log"), true},
		"compact redirection":              {job("", "pnpm --filter @fix/a test >out/a.log"), true},
		"a file after coverage.enabled":    {job("", "pnpm --filter @fix/a exec vitest run --coverage.enabled src/x.test.ts"), false},
		"a filter after coverage.enabled":  {job("", "pnpm --filter @fix/a exec vitest run --coverage.enabled src"), false},
		"coverage provider only":           {job("", "pnpm --filter @fix/a exec vitest run --coverage.provider v8"), true},
		"a file after coverage provider":   {job("", "pnpm --filter @fix/a exec vitest run --coverage.provider v8 src/x.test.ts"), false},
		"its output in a file":             {job("", "pnpm --filter @fix/a test 2>&1 | tee out/a.log"), true},
		"only one folder":                  {job("", "pnpm --filter @fix/a exec vitest run --dir src/unit"), false},
	} {
		t.Run(name, func(t *testing.T) {
			root, projects := workspace(t, map[string]string{
				"packages/a/package.json":   manifestTestOnly,
				"packages/b/package.json":   manifestTestOnly,
				".github/workflows/own.yml": c.workflow,
			})
			discovered, err := Discover(projects, root)
			require.NoError(t, err)
			entry := RegisterEntry{Name: "@fix/a", Scripts: []string{"test"}, Reason: "own.yml runs it"}
			assert.Equal(t, c.runs, len(UnrunElsewhere([]RegisterEntry{entry}, discovered, root)) == 0)
		})
	}
}

// @scenario "An integration script no single report covers fails the job"
func TestUnjudgedRefusesAChainedIntegrationScript(t *testing.T) {
	bodies := map[string]string{
		"test":                    "node --test && vitest run",
		"test:integration":        "vitest run --config a && vitest run --config b",
		"test:integration:reader": "vitest run && node after.mjs",
		"test:integration:alone":  "prepare && vitest run --config c",
	}
	discovered := []Package{*pkg("@fix/a", "test", "test:integration", "test:integration:alone", "test:integration:reader"), *pkg("@fix/out", "test:integration")}
	lines := Unjudged(discovered, map[string]string{"@fix/out": "own.yml"}, func(_ *Package, script string) string { return bodies[script] })
	require.Len(t, lines, 2)
	assert.Contains(t, lines[0], "'test:integration' is not one 'vitest run'")
	assert.Contains(t, lines[1], "'test:integration:reader' is not one 'vitest run'")
	assert.Equal(t, laneIntegration, LaneOf("test:integration:alone"))
}

func TestPrepareRefusesAChainedIntegrationScript(t *testing.T) {
	root, projects := workspace(t, map[string]string{
		"packages/a/package.json":         `{"scripts":{"test:integration":"vitest run --config a && vitest run --config b"}}`,
		".github/package-suites.excluded": "# none\n",
	})
	_, err := Prepare(Inputs{Root: root, Out: io.Discard, ListProjects: func() ([]PnpmProject, error) { return projects, nil }})
	require.Error(t, err)
	assert.Contains(t, strings.Join(FailureLines(err), "\n"), "::error file=packages/a/package.json::'test:integration' is not one")
}

func TestUnrunSkipsInstalledTreesAndNamesAFileOutsideAnyPackage(t *testing.T) {
	assert.Equal(t, []string{"tools/x.integration.test.ts"}, unrunIn(t, map[string]string{
		"packages/a/package.json":                             manifestTestOnly,
		"packages/a/node_modules/b/src/x.integration.test.ts": "",
		"packages/a/.cache/x.integration.test.ts":             "",
		"tools/x.integration.test.ts":                         "",
	}))
}

// @scenario "An integration test file no CI script collects fails the job"
func TestPrepareRefusesAWorkspaceWithAFileNoLaneCollects(t *testing.T) {
	root, projects := workspace(t, map[string]string{
		"packages/a/package.json":              manifestTestOnly,
		"packages/a/vitest.config.ts":          unitConfig,
		"packages/a/src/x.integration.test.ts": "",
		".github/package-suites.excluded":      "@fix/a  test  # own workflow\n",
	})
	_, err := Prepare(Inputs{Root: root, Out: io.Discard, ListProjects: func() ([]PnpmProject, error) { return projects, nil }})
	require.Error(t, err)
	assert.Contains(t, strings.Join(FailureLines(err), "\n"), "::error file=packages/a/src/x.integration.test.ts::no CI job runs this file")
}

// @scenario "A package excluded for one script still runs its other one"
func TestExcludeLeavesOutOnlyTheNamedScripts(t *testing.T) {
	discovered := []Package{*pkg("@fix/app", "test", "test:integration"), *pkg("@fix/sdk", "test")}
	entries := []RegisterEntry{
		{Name: "@fix/app", Scripts: []string{"test"}, Reason: "test-unit runs it"},
		{Name: "@fix/sdk", Scripts: []string{"test"}, Reason: "own workflow"},
	}
	excluded := Exclude(discovered, entries)
	assert.Equal(t, map[string]string{"@fix/sdk": "own workflow"}, excluded)
	assert.Equal(t, []string{"test:integration"}, discovered[0].Scripts)
	assert.Equal(t, []string{"test"}, discovered[1].Scripts)
}

// proofRoot is a workspace whose @fix/a has an integration lane, with the silent register given.
func proofRoot(t *testing.T, silent string) *Plan {
	t.Helper()
	root, projects := workspace(t, map[string]string{
		"packages/a/package.json":         `{"scripts":{"test":"vitest run","test:integration":"vitest run --config int"}}`,
		"packages/a/src/s.test.ts":        "",
		".github/package-suites.excluded": "# none\n",
		".github/package-suites.silent":   silent,
	})
	plan, err := Prepare(Inputs{Root: root, Out: io.Discard, ListProjects: func() ([]PnpmProject, error) { return projects, nil }})
	require.NoError(t, err)
	return plan
}

// reportingSpawn writes a report naming one file with one test of that status, as vitest would.
func reportingSpawn(t *testing.T, root, status string) (Spawn, *[][]string) {
	t.Helper()
	calls := &[][]string{}
	return func(args, _ []string, _ io.Writer) (func() int, error) {
		*calls = append(*calls, args)
		for _, arg := range args {
			if file, ok := strings.CutPrefix(arg, "--outputFile.json="); ok && status != "" {
				raw, err := json.Marshal(map[string]any{"testResults": []any{map[string]any{
					"name": filepath.Join(root, "packages", "a", "src", "s.test.ts"), "assertionResults": []any{map[string]any{"status": status}},
				}}})
				require.NoError(t, err)
				require.NoError(t, os.WriteFile(file, raw, 0o600))
			}
		}
		return func() int { return 0 }, nil
	}, calls
}

func executeProof(t *testing.T, silent, status string, env Env) (int, string, [][]string) {
	t.Helper()
	plan := proofRoot(t, silent)
	spawn, calls := reportingSpawn(t, plan.Root, status)
	out := &bytes.Buffer{}
	code := Execute(plan, Execution{Env: env, Spawn: spawn, Cores: 1, Out: out, ErrOut: io.Discard})
	return code, out.String(), *calls
}

// @scenario "An integration file that skips every test fails the job"
func TestExecuteFailsWhenAnIntegrationFileSkipsEveryTest(t *testing.T) {
	code, out, _ := executeProof(t, "", "skipped", Env{RequirePasses: "1"})
	assert.Equal(t, 1, code)
	assert.Contains(t, out, "::error file=packages/a/src/s.test.ts::every test of this file was skipped")
	assert.Contains(t, out, "::error::@fix/a failed (pnpm run test:integration)")
}

// skippingSpawn prints what vitest prints for a skipped file, in color, in the unit lane, and
// writes a passing report in the integration one.
func skippingSpawn(t *testing.T, root, line string) Spawn {
	t.Helper()
	reporting, _ := reportingSpawn(t, root, "passed")
	return func(args, env []string, out io.Writer) (func() int, error) {
		if slices.Contains(args, "nx") {
			_, _ = io.WriteString(out, line)
		}
		return reporting(args, env, out)
	}
}

// @scenario "An integration file that skips every test fails the job"
func TestExecuteFailsWhenAUnitSuiteSkipsAnIntegrationFile(t *testing.T) {
	const skipped = " \x1b[2m\x1b[90m↓\x1b[39m\x1b[22m shared src/db.integration.test.ts \x1b[2m(\x1b[22m2 tests\x1b[2m | \x1b[22m2 skipped\x1b[2m)\x1b[22m\n ↓ src/x.unit.test.ts (1 test | 1 skipped)\n"
	for _, concurrency := range []int{1, 2} {
		plan := proofRoot(t, "")
		plan.Concurrency = concurrency
		out := &bytes.Buffer{}
		code := Execute(plan, Execution{Env: Env{RequirePasses: "1"}, Spawn: skippingSpawn(t, plan.Root, skipped), Cores: 1, Out: out, ErrOut: io.Discard})
		assert.Equal(t, 1, code, out.String())
		assert.Contains(t, out.String(), "::error file=packages/a/src/db.integration.test.ts::every test of this file was skipped")
		assert.NotContains(t, out.String(), "::error file=packages/a/src/x.unit.test.ts")
	}
}

func TestExecuteFailsWhenAnIntegrationSuiteLeavesNoReport(t *testing.T) {
	code, out, _ := executeProof(t, "", "", Env{RequirePasses: "1"})
	assert.Equal(t, 1, code)
	assert.Contains(t, out, "left no test report")
}

func TestExecutePassesAnIntegrationFileThatPassedATest(t *testing.T) {
	code, out, calls := executeProof(t, "", "passed", Env{RequirePasses: "1"})
	assert.Equal(t, 0, code, out)
	require.Len(t, calls, 2)
	assert.NotContains(t, strings.Join(calls[0], " "), "--reporter", "only the integration lane is asked for a report")
	assert.Contains(t, calls[1], "--reporter=github-actions")
}

// @scenario "An integration file registered as silent may skip every test"
func TestExecuteLetsARegisteredFileSkip(t *testing.T) {
	code, out, _ := executeProof(t, "packages/a/src/s.test.ts  # needs a provider key\n", "skipped", Env{RequirePasses: "1"})
	assert.Equal(t, 0, code, out)
}

func TestExecuteAsksForNoReportWhereTheDatastoresMayBeAbsent(t *testing.T) {
	code, _, calls := executeProof(t, "", "skipped", Env{})
	assert.Equal(t, 0, code)
	assert.NotContains(t, strings.Join(calls[1], " "), "--reporter")
}

func TestReadSilentRefusesAFileThatIsGoneAndALineWithoutAReason(t *testing.T) {
	root, _ := workspace(t, map[string]string{".github/package-suites.silent": "gone.test.ts  # key\nbare.test.ts\n"})
	_, err := readSilent(root)
	require.Error(t, err)
	lines := strings.Join(FailureLines(err), "\n")
	assert.Contains(t, lines, "'gone.test.ts' does not exist")
	assert.Contains(t, lines, "'bare.test.ts' is not '<test file>  # why it skips in CI'")
}

func TestSilentFilesRefusesAReportItCannotRead(t *testing.T) {
	for _, raw := range []string{"not json", `{"testResults":[]}`} {
		_, err := SilentFiles([]byte(raw), "/w")
		require.Error(t, err, raw)
	}
}

// @scenario "The package suites job asks every integration file for a passed test after the upgrade"
func TestThePackageSuitesJobRequiresPassesAfterTheUpgrade(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	workflow, err := ciscan.Load(root, ".github/workflows/langwatch-app-ci.yml")
	require.NoError(t, err)
	steps := workflow.Jobs["package-suites"].Steps
	upgrade := slices.IndexFunc(steps, func(step ciscan.Step) bool { return strings.Contains(step.Run, "pnpm task upgrade") })
	suites := slices.IndexFunc(steps, func(step ciscan.Step) bool { return strings.Contains(step.Run, "go run ./cmd/packagesuites") })
	require.NotEqual(t, -1, upgrade)
	require.Greater(t, suites, upgrade, "the suites run before the upgrade migrated the test databases")
	assert.Equal(t, "1", steps[suites].Env["PACKAGE_SUITES_REQUIRE_PASSES"])
}

// @scenario "The three applications' integration suites run in the package suites job"
func TestTheApplicationsIntegrationSuitesAreNotExcluded(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	entries, err := readRegister(root)
	require.NoError(t, err)
	for _, app := range []string{"api", "worker"} {
		scripts, err := manifestScripts(filepath.Join(root, "apps", app, "package.json"))
		require.NoError(t, err)
		assert.Contains(t, ScriptsFor(scripts), "test:integration", app)
	}
	for _, entry := range entries {
		if entry.Name == "@langwatch/platform-api" || entry.Name == "@langwatch/worker" {
			assert.Equal(t, []string{"test"}, entry.Scripts, entry.Name)
		}
	}
}
