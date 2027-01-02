package ciguard

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

func repoWorkflow(t *testing.T, name string) *ciscan.Workflow {
	t.Helper()
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	workflow, err := ciscan.Load(root, ciscan.WorkflowDir+"/"+name)
	require.NoError(t, err)

	return workflow
}

func rawWorkflow(t *testing.T, name string) string {
	t.Helper()
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	raw, err := os.ReadFile(filepath.Join(root, ciscan.WorkflowDir, name))
	require.NoError(t, err)

	return string(raw)
}

// starts reports whether a change to file starts a workflow filtered on paths.
func starts(paths []string, file string) bool {
	return slices.ContainsFunc(paths, func(glob string) bool {
		pattern := regexp.QuoteMeta(glob)
		for _, wild := range [][2]string{{"\\*\\*/", "(.+/)?"}, {"\\*\\*", ".+"}, {"\\*", "[^/]*"}} {
			pattern = strings.ReplaceAll(pattern, wild[0], wild[1])
		}

		return regexp.MustCompile("^" + pattern + "$").MatchString(file)
	})
}

func jobStep(t *testing.T, workflow *ciscan.Workflow, job, name string) ciscan.Step {
	t.Helper()
	steps := workflow.Jobs[job].Steps
	at := slices.IndexFunc(steps, func(s ciscan.Step) bool { return s.Name == name })
	require.GreaterOrEqual(t, at, 0, "%s: job %s has no step %q", workflow.Path, job, name)

	return steps[at]
}

const onlyScheduledOrByHand = "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'"

// @scenario "A push to main runs every product check"
func TestEveryWorkflowThePullRequestCallsStartsOnEveryPush(t *testing.T) {
	var diffing []string
	for _, job := range pullRequestCalls(t) {
		workflow := repoWorkflow(t, job)
		assert.Empty(t, workflow.On.Push.Paths, "%s filters its push to main by path", job)
		if diffsPushes(workflow) {
			diffing = append(diffing, job)
		}
	}
	assert.ElementsMatch(t, []string{
		"langevals-ci.yml", "mcp-javascript-ci.yml", "sdk-go-ci.yml", "sdk-javascript-ci.yml",
	}, diffing)
}

func pullRequestCalls(t *testing.T) []string {
	t.Helper()
	raw := rawWorkflow(t, "pr.yml")
	var called []string
	for _, match := range regexp.MustCompile(`uses: \./\.github/workflows/(\S+)`).FindAllStringSubmatch(raw, -1) {
		called = append(called, match[1])
	}
	require.NotEmpty(t, called)

	return called
}

func diffsPushes(workflow *ciscan.Workflow) bool {
	for _, name := range workflow.JobNames() {
		steps := workflow.Jobs[name].Steps
		for i := range steps {
			if strategy, _ := steps[i].StringWith("push-strategy"); strategy == "diff" {
				return true
			}
		}
	}

	return false
}

// @scenario "A push to main starts a path-filtered workflow only for its own paths"
func TestPathFilteredWorkflowsStayOutOfUnrelatedPushes(t *testing.T) {
	for _, name := range []string{
		"agent-plugin-ci.yml", "clickhouse-serverless-chart.yml", "dependency-scanners.yml",
		"go-services.yaml", "langwatch-chart.yml", "seedgen-memory.yml", "ssrf-conformance.yaml",
	} {
		push := repoWorkflow(t, name).On.Push.Paths
		assert.True(t, starts(push, ".github/workflows/"+name), "%s does not start when it changes itself", name)
		assert.False(t, starts(push, "modules/trace/browser/src/ui/sections/trace-list.tsx"), name)
	}
}

// @scenario "A push to main runs every Go test and guard"
func TestEveryPushRunsTheGoTestsAndGuards(t *testing.T) {
	assert.Empty(t, repoWorkflow(t, "go-ci.yaml").On.Push.Paths)
	assert.Contains(t, rawWorkflow(t, "go-ci.yaml"), "on:\n  push:\n    branches: [main]\n")
	assert.Contains(t, rawWorkflow(t, "go-ci.yaml"), "if: github.event_name != 'pull_request'\n        id: force\n        run: echo \"go=true\"")
}

// @scenario "A file the Go tests or guards read starts them on a pull request"
func TestWhatTheGoTestsReadStartsThem(t *testing.T) {
	raw := rawWorkflow(t, "go-ci.yaml")
	paths := repoWorkflow(t, "go-ci.yaml").On.PullRequest.Paths
	for file, key := range map[string]string{
		"infra/docker/Dockerfile.langyagent":                             "ciguards",
		"infra/docker/Dockerfile.langevals":                              "ciguards",
		"apps/docs/package.json":                                         "ciguards",
		"modules/trace/process/package.json":                             "ciguards",
		"modules/trace/process/vitest.config.ts":                         "ciguards",
		"pnpm-workspace.yaml":                                            "ciguards",
		".github/package-suites.excluded":                                "ciguards",
		"charts/langwatch/values.yaml":                                   "go",
		"charts/langyagent/templates/deployment.yaml":                    "go",
		"infra/docker/Dockerfile":                                        "go",
		"dev/scripts/fixtures/dev-log-lines.jsonl":                       "go",
		"dev/scripts/migration-compat-smoke/run-old-image.sh":            "go",
		"dev/tests/modes/saas.env":                                       "go",
		".github/scripts/sign-image.sh":                                  "go",
		"charts/gateway/values.yaml":                                     "go",
		"docs/ai-gateway/parameter-mapping.mdx":                          "go",
		"modules/gateway/process/src/rules/gateway-debit.rules.ts":       "go",
		"modules/model-provider/contract/src/catalog/model-catalog.json": "go",
		"packages/prisma-client/prisma/schema.prisma":                    "go",
		"go.work": "go",
		"modules/evaluator/contract/src/retired-evaluators.ragas.ts": "upgradelab",
	} {
		assert.True(t, starts(paths, file), file)
		assert.True(t, starts(filterPaths(t, raw, key), file), "%s: %s", key, file)
	}
	run := repoWorkflow(t, "go-ci.yaml").Jobs["ci-guards"].Steps
	assert.Contains(t, run[len(run)-2].Run, "go test -count=1 ./tools/ciguard/... ./tools/docsdeploy/... ./tools/packagesuites/...")
}

// @scenario "A pull request with no Go changes does not run the Go advisory scanner"
func TestGoAdvisoriesStayOutOfPullRequestsWithoutGo(t *testing.T) {
	paths := repoWorkflow(t, "dependency-scanners.yml").On.PullRequest.Paths
	for _, file := range []string{"apps/ui/src/main.tsx", "sdks/python/pyproject.toml", "pnpm-lock.yaml"} {
		assert.False(t, starts(paths, file), file)
	}
	secrets := repoWorkflow(t, "code-scanners.yml")
	assert.Empty(t, secrets.On.PullRequest.Paths)
	assert.Empty(t, secrets.Jobs["secrets"].If)
	for _, scanner := range []string{"gitleaks", "trufflehog"} {
		assert.Empty(t, jobStep(t, secrets, "secrets", scanner).If, scanner)
	}
}

// @scenario "A Go change runs the Go advisory scanner before and after merge"
func TestGoAdvisoriesRunForEveryGoChange(t *testing.T) {
	workflow := repoWorkflow(t, "dependency-scanners.yml")
	for _, file := range []string{
		"services/aigateway/main.go", "pkg/go.mod", "pkg/go.sum", "go.work", ".github/workflows/dependency-scanners.yml",
	} {
		assert.True(t, starts(workflow.On.PullRequest.Paths, file), "pull request: %s", file)
		assert.True(t, starts(workflow.On.Push.Paths, file), "push: %s", file)
	}
	job := workflow.Jobs["go-advisories"]
	assert.Empty(t, job.If)
	assert.Nil(t, jobStep(t, workflow, "go-advisories", "govulncheck").ContinueOnError)
}

// @scenario "The scheduled scan runs every dependency scanner"
func TestTheWeeklyScanReadsEveryManifest(t *testing.T) {
	workflow := repoWorkflow(t, "dependency-scanners.yml")
	assertWeekly(t, "dependency-scanners.yml")
	assert.Empty(t, workflow.Jobs["go-advisories"].If)
	assert.Equal(t, onlyScheduledOrByHand, workflow.Jobs["python-advisories"].If)
}

func assertWeekly(t *testing.T, name string) {
	t.Helper()
	assert.Regexp(t, "(?m)^    - cron: \"\\d+ \\d+ \\* \\* 1\"$", rawWorkflow(t, name))
}

// @scenario "The SQL migrations are scanned every week"
func TestTheWeeklyScanReadsTheMigrations(t *testing.T) {
	workflow := repoWorkflow(t, "code-scanners.yml")
	assertWeekly(t, "code-scanners.yml")
	assert.Equal(t, onlyScheduledOrByHand, workflow.Jobs["migrations-sql"].If)
	scan := jobStep(t, workflow, "migrations-sql", "Scan the migrations")
	assert.Contains(t, scan.Run, "--error")
	assert.Nil(t, scan.ContinueOnError)

	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	words := strings.Fields(scan.Run)
	config := slices.Index(words, "--config")
	require.GreaterOrEqual(t, config, 0)
	assert.FileExists(t, filepath.Join(root, words[config+1]))
	folder := words[len(words)-1]
	migrations, err := filepath.Glob(filepath.Join(root, folder, "*.sql"))
	require.NoError(t, err)
	assert.NotEmpty(t, migrations, "semgrep reads %s, which holds no .sql file", folder)
}

// @scenario "The scan script's own tests run when the script changes"
func TestTheScopingTestsReadWhatTheyCover(t *testing.T) {
	step := jobStep(t, repoWorkflow(t, "code-scanners.yml"), "secrets", "Scoping tests")
	assert.Equal(t, "\u0024{{ github.base_ref }}", step.Env["BASE_REF"])
	guard, _, found := strings.Cut(step.Run, "; then")
	require.True(t, found)
	assert.Contains(t, guard, "[ -n \"$BASE_REF\" ] && git diff --quiet")
	for _, file := range []string{
		".github/scripts/secrets-scan.sh", ".github/scripts/__tests__/secrets-scan.test.sh", ".github/workflows/code-scanners.yml",
	} {
		assert.Contains(t, guard, file)
	}
}

// @scenario "A pull request builds the gateway and langyagent images only for what defines them"
func TestServiceImagesBuildForTheirDefinition(t *testing.T) {
	paths := repoWorkflow(t, "go-services.yaml").On.PullRequest.Paths
	for _, file := range []string{"services/aigateway/adapters/router.go", "sdks/typescript/src/index.ts", "pkg/ssrf/dial.go"} {
		assert.False(t, starts(paths, file), file)
	}
	for _, file := range []string{
		"infra/docker/Dockerfile.go-services", "infra/docker/Dockerfile.langyagent", "pkg/go.mod",
		"services/langyworker/src/index.ts", "sdks/typescript/copy-types.sh",
	} {
		assert.True(t, starts(paths, file), file)
	}
	publish := rawWorkflow(t, "publish-docker-ecr.yml")
	assert.Contains(t, publish, "infra/docker/Dockerfile.go-services")
	assert.Contains(t, publish, "infra/docker/Dockerfile.langyagent")
}

// @scenario "A pull request that changes only the lockfile renders no chart"
func TestALockfileChangeRendersTheChartOnMainOnly(t *testing.T) {
	workflow := repoWorkflow(t, "langwatch-chart.yml")
	for _, file := range []string{"pnpm-lock.yaml", "package.json"} {
		assert.False(t, starts(workflow.On.PullRequest.Paths, file), file)
		assert.True(t, starts(workflow.On.Push.Paths, file), file)
	}
}

// @scenario "An image change without a chart change runs one kind leg"
func TestTheOverlaysLegWaitsForAChartChange(t *testing.T) {
	raw := rawWorkflow(t, "langwatch-chart.yml")
	assert.True(t, starts(filterPaths(t, raw, "e2e"), "infra/docker/Dockerfile"))
	overlays := filterPaths(t, raw, "overlays")
	assert.False(t, starts(overlays, "infra/docker/Dockerfile"))
	assert.True(t, starts(overlays, "charts/langwatch/values.yaml"))
	assert.Contains(t, raw, "github.event_name != 'pull_request' || needs.render.outputs.overlays == 'true'")
}

// filterPaths reads one key of a workflow's dorny/paths-filter block.
func filterPaths(t *testing.T, raw, key string) []string {
	t.Helper()
	_, block, found := strings.Cut(raw, "\n            "+key+":\n")
	require.True(t, found, "no %s filter", key)
	var paths []string
	for line := range strings.SplitSeq(block, "\n") {
		if strings.HasPrefix(line, "              #") {
			continue
		}
		item, isItem := strings.CutPrefix(line, "              - ")
		if !isItem {
			break
		}
		paths = append(paths, strings.Trim(item, "'\""))
	}

	return paths
}
