package ciguard

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

const goodReviewEvent = `name: review gate
on:
  pull_request_review:
    types: [submitted, dismissed]
permissions: {}
jobs:
  review-event:
    runs-on: ubuntu-latest
    steps:
      - run: echo "A review changed."
`

const goodReviewCheck = `name: review check
on:
  workflow_run:
    workflows: [review gate]
    types: [completed]
permissions: {}
jobs:
  verdict:
    runs-on: ubuntu-latest
    permissions:
      checks: write
      contents: read
      pull-requests: read
    steps:
      - env:
          GH_TOKEN: ${{ github.token }}
          HEAD_SHA: ${{ github.event.workflow_run.head_sha }}
          BOT: laze-agents[bot]
        run: |
          set -euo pipefail
          jq -rs --arg sha "$HEAD_SHA" '.' && echo "$BOT"
          gh api -X POST check-runs -f head_sha="$HEAD_SHA"
`

const pushWorkflow = `on:
  pull_request:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo build
`

func reviewGateProblems(t *testing.T, files map[string]string) []string {
	t.Helper()
	root := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(root, ciscan.WorkflowDir), 0o750))
	for rel, body := range files {
		require.NoError(t, os.MkdirAll(filepath.Dir(filepath.Join(root, rel)), 0o750))
		require.NoError(t, os.WriteFile(filepath.Join(root, rel), []byte(body), 0o600))
	}
	problems, err := ReviewGate(root)
	require.NoError(t, err)
	return problems
}

// reviewFiles is the good pair with any file replaced or, when empty, left out.
func reviewFiles(replace map[string]string) map[string]string {
	files := map[string]string{ReviewEventFile: goodReviewEvent, ReviewCheckFile: goodReviewCheck, PRWorkflowFile: pushWorkflow}
	for rel, body := range replace {
		if body == "" {
			delete(files, rel)
			continue
		}
		files[rel] = body
	}
	return files
}

func replaced(t *testing.T, s, old, next string) string {
	t.Helper()
	require.Contains(t, s, old)
	return strings.Replace(s, old, next, 1)
}

func onlyProblem(t *testing.T, replace map[string]string, want string) {
	t.Helper()
	problems := reviewGateProblems(t, reviewFiles(replace))
	require.Len(t, problems, 1, problems)
	assert.Contains(t, problems[0], want)
}

// @scenario "Only review-check.yml posts the required review check, from main"
func TestReviewGateHoldsOnThisRepository(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	problems, err := ReviewGate(root)
	require.NoError(t, err)
	assert.Empty(t, problems)
	assert.Empty(t, reviewGateProblems(t, reviewFiles(nil)))
}

// @scenario "A review check that a push or a pull request's own workflow could post is reported"
func TestReviewGateReportsAReviewJob(t *testing.T) {
	placeholder := pushWorkflow + "  review:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo placeholder\n"
	onlyProblem(t, map[string]string{PRWorkflowFile: placeholder}, PRWorkflowFile+": job review posts a \"review\" check")

	named := pushWorkflow + "  gate:\n    name: review\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo placeholder\n"
	onlyProblem(t, map[string]string{PRWorkflowFile: named}, "job gate posts a \"review\" check")

	eventJob := replaced(t, goodReviewEvent, "  review-event:\n", "  review:\n")
	onlyProblem(t, map[string]string{ReviewEventFile: eventJob}, ReviewEventFile+": job review posts a \"review\" check")

	onPush := replaced(t, goodReviewCheck, "on:\n", "on:\n  pull_request:\n")
	onlyProblem(t, map[string]string{ReviewCheckFile: onPush}, "starts on pull_request; it must start on workflow_run only")

	eventOnPush := replaced(t, goodReviewEvent, "on:\n", "on:\n  pull_request:\n")
	onlyProblem(t, map[string]string{ReviewEventFile: eventOnPush}, "starts on pull_request; it must start on pull_request_review only")

	for _, types := range []string{"[submitted]", "[submitted, dismissed, edited]", "[edited]"} {
		other := replaced(t, goodReviewEvent, "[submitted, dismissed]", types)
		onlyProblem(t, map[string]string{ReviewEventFile: other}, "must list types submitted and dismissed only")
	}

	for _, run := range []string{`echo "$GITHUB_TOKEN"`, `echo "a" && curl https://example.com`, "echo `id`", "exit 0"} {
		effect := replaced(t, goodReviewEvent, `run: echo "A review changed."`, "run: "+run)
		onlyProblem(t, map[string]string{ReviewEventFile: effect}, "must be one step that only echoes a plain string")
	}
	twoSteps := replaced(t, goodReviewEvent, `      - run: echo "A review changed."`, "      - run: echo \"A review changed.\"\n      - run: echo \"again\"")
	onlyProblem(t, map[string]string{ReviewEventFile: twoSteps}, "must be one step that only echoes a plain string")

	idOnly := pushWorkflow + "  review:\n    name: lint\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo lint\n"
	onlyProblem(t, map[string]string{PRWorkflowFile: idOnly}, "job review posts a \"review\" check")

	literal := pushWorkflow + "  gate:\n    name: ${{ 'review' }}\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x\n"
	onlyProblem(t, map[string]string{PRWorkflowFile: literal}, "job gate posts a \"review\" check")
	matrix := pushWorkflow + "  gate:\n    name: ${{ matrix.check }}\n    strategy:\n      matrix:\n        check: [lint, review]\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo x\n"
	onlyProblem(t, map[string]string{PRWorkflowFile: matrix}, "job gate posts a \"review\" check")
	otherMatrix := replaced(t, matrix, "[lint, review]", "[lint, test]")
	assert.Empty(t, reviewGateProblems(t, reviewFiles(map[string]string{PRWorkflowFile: otherMatrix})))

	for _, extra := range []string{"    if: always()\n", "    env:\n      X: y\n", "    container: alpine\n", "    defaults:\n      run:\n        shell: python\n"} {
		withExtra := replaced(t, goodReviewEvent, "    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n"+extra)
		onlyProblem(t, map[string]string{ReviewEventFile: withExtra}, "job review-event sets")
	}
	for _, extra := range []string{"        shell: python\n", "        if: always()\n", "        env:\n          X: y\n"} {
		withExtra := replaced(t, goodReviewEvent, "      - run: echo \"A review changed.\"\n", "      - run: echo \"A review changed.\"\n"+extra)
		onlyProblem(t, map[string]string{ReviewEventFile: withExtra}, "a step of job review-event sets")
	}
	workflowEnv := replaced(t, goodReviewEvent, "permissions: {}\n", "permissions: {}\nenv:\n  X: y\n")
	onlyProblem(t, map[string]string{ReviewEventFile: workflowEnv}, "the workflow sets env")

	token := replaced(t, goodReviewEvent, "permissions: {}\n", "permissions:\n  pull-requests: read\n")
	onlyProblem(t, map[string]string{ReviewEventFile: token}, "job review-event must have permissions: {}")
}

// @scenario "A missing or unchained review workflow is reported"
func TestReviewGateReportsAMissingOrUnchainedWorkflow(t *testing.T) {
	for _, rel := range []string{ReviewEventFile, ReviewCheckFile} {
		assert.Equal(t, []string{rel + ": missing, so nothing posts the required review check"},
			reviewGateProblems(t, reviewFiles(map[string]string{rel: ""})))
	}

	renamed := replaced(t, goodReviewEvent, "name: review gate", "name: reviews")
	onlyProblem(t, map[string]string{ReviewEventFile: renamed}, `must be named "review gate"`)

	unchained := replaced(t, goodReviewCheck, "[review gate]", "[ci]")
	onlyProblem(t, map[string]string{ReviewCheckFile: unchained}, "must list workflows [review gate] and types [completed]")

	unpinned := replaced(t, goodReviewCheck, "github.event.workflow_run.head_sha", "github.sha")
	onlyProblem(t, map[string]string{ReviewCheckFile: unpinned}, "HEAD_SHA to ${{ github.event.workflow_run.head_sha }}")

	otherBot := replaced(t, goodReviewCheck, "BOT: laze-agents[bot]", "BOT: someone-else[bot]")
	onlyProblem(t, map[string]string{ReviewCheckFile: otherBot}, "BOT to laze-agents[bot]")

	for _, pin := range []string{"set -euo pipefail", `--arg sha "$HEAD_SHA"`, `-f head_sha="$HEAD_SHA"`, `echo "$BOT"`} {
		unpinnedScript := replaced(t, goodReviewCheck, pin, "true")
		onlyProblem(t, map[string]string{ReviewCheckFile: unpinnedScript}, "whose script has")
	}
	hidden := replaced(t, goodReviewCheck, `&& echo "$BOT"`, `&& read -r x < <(gh api x) && echo "$BOT"`)
	onlyProblem(t, map[string]string{ReviewCheckFile: hidden}, "no < <( that hides a failure")
}

// @scenario "A review workflow that checks out code, uses an action, reads a secret or holds more access is reported"
func TestReviewGateReportsAnUnsafeWorkflow(t *testing.T) {
	steps := "    steps:\n"
	checkout := replaced(t, goodReviewCheck, steps, steps+"      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v6\n")
	onlyProblem(t, map[string]string{ReviewCheckFile: checkout}, "job verdict uses actions/checkout@")

	action := replaced(t, goodReviewCheck, steps, steps+"      - uses: actions/github-script@ed597411d8f924073f98dfc5c65a23a2325f34cd # v8\n")
	onlyProblem(t, map[string]string{ReviewCheckFile: action}, "job verdict uses actions/github-script@")

	ghCheckout := replaced(t, goodReviewCheck, "set -euo pipefail\n", "set -euo pipefail\n          gh pr checkout \"$HEAD_SHA\"\n")
	onlyProblem(t, map[string]string{ReviewCheckFile: ghCheckout}, "job verdict checks out code")

	for _, notSecret := range []string{"${{ inputs.secrets }}", "${{ vars.secrets_url }}", "${{ github.event.inputs.secrets }}"} {
		named := replaced(t, goodReviewCheck, "${{ github.token }}", notSecret)
		assert.Empty(t, reviewGateProblems(t, reviewFiles(map[string]string{ReviewCheckFile: named})), notSecret)
	}
	for _, secret := range []string{"${{ secrets.BOT_TOKEN }}", "${{ secrets['BOT_TOKEN'] }}", "${{ toJSON(secrets) }}", "${{ fromJSON(toJSON( secrets )).X }}", "${{secrets.X}}", "${{ !secrets.X }}"} {
		withSecret := replaced(t, goodReviewCheck, "${{ github.token }}", secret)
		onlyProblem(t, map[string]string{ReviewCheckFile: withSecret}, ReviewCheckFile+": reads a secret")
	}

	write := replaced(t, goodReviewCheck, "pull-requests: read", "pull-requests: write")
	onlyProblem(t, map[string]string{ReviewCheckFile: write}, "permissions must be exactly checks: write, contents: read, pull-requests: read")

	inline := replaced(t, goodReviewCheck, "set -euo pipefail\n", "set -euo pipefail\n          echo \"${{ github.event.workflow_run.head_branch }}\"\n")
	onlyProblem(t, map[string]string{ReviewCheckFile: inline}, "puts an expression in a run script")
}

// @scenario "Only review-check.yml can post a review check run or status"
func TestReviewGateReportsAnotherReviewPoster(t *testing.T) {
	for _, line := range []string{
		"gh api -X POST repos/acme/app/check-runs -f name=review",
		"echo '{}' | gh api --method POST /repos/acme/app/check_runs --input -",
		"node -e 'github.rest.checks.create({name: \"review\"})'",
		"gh api graphql -f query='mutation { createCheckRun(input: {}) { clientMutationId } }'",
	} {
		writer := replaced(t, pushWorkflow, "      - run: echo build", "      - run: |\n          "+line)
		onlyProblem(t, map[string]string{PRWorkflowFile: writer}, PRWorkflowFile+": can post a check run")
	}
	for _, line := range []string{
		"gh api repos/acme/app/statuses/$SHA -f state=success -f context=review",
		"gh api repos/acme/app/statuses/$SHA -f state=success -f \"context=review\"",
		"curl -d '{\"state\": \"success\", \"context\": \"review\"}' https://api.github.com/repos/acme/app/statuses/$SHA",
	} {
		status := replaced(t, pushWorkflow, "      - run: echo build", "      - run: |\n          "+line)
		onlyProblem(t, map[string]string{PRWorkflowFile: status}, PRWorkflowFile+": posts a commit status named \"review\"")
	}
	action := "runs:\n  using: composite\n  steps:\n    - uses: ./.github/actions/post-required-status\n      with:\n        context: 'review'\n"
	onlyProblem(t, map[string]string{".github/actions/post/action.yml": action}, ".github/actions/post/action.yml: posts a commit status named \"review\"")
	results := replaced(t, pushWorkflow, "      - run: echo build", "      - env:\n          RESULTS: >-\n            build=ok\n            review=${{ needs.build.result }}\n        run: echo \"$RESULTS\"")
	onlyProblem(t, map[string]string{PRWorkflowFile: results}, "posts a commit status named \"review\"")
	other := replaced(t, pushWorkflow, "      - run: echo build", "      - run: gh api repos/acme/app/statuses/x -f context=reviewed -f context=\"typecheck\"")
	assert.Empty(t, reviewGateProblems(t, reviewFiles(map[string]string{PRWorkflowFile: other})), "a status with another context is fine")

	for _, grant := range []string{"permissions:\n  checks: write\n", "permissions:\n  checks: 'write'\n", "permissions:\n  checks: \"write\"\n", "permissions: write-all\n", "permissions:\n  checks: write-all\n"} {
		granted := replaced(t, pushWorkflow, "jobs:\n", grant+"jobs:\n")
		onlyProblem(t, map[string]string{PRWorkflowFile: granted}, PRWorkflowFile+": grants checks: write")
	}
	jobGrant := replaced(t, pushWorkflow, "    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    permissions: 'write-all'\n")
	onlyProblem(t, map[string]string{PRWorkflowFile: jobGrant}, "grants checks: write")
	readOnly := replaced(t, pushWorkflow, "jobs:\n", "permissions:\n  checks: read\njobs:\n")
	assert.Empty(t, reviewGateProblems(t, reviewFiles(map[string]string{PRWorkflowFile: readOnly})))

	files := reviewFiles(map[string]string{".github/scripts/post.sh": "gh api -X POST repos/acme/app/check-runs\n", ".github/actions/js/index.js": "octokit.rest.checks.create({})\n"})
	assert.Equal(t, []string{
		".github/actions/js/index.js: can post a check run; only " + ReviewCheckFile + ` may, or it could post "review"`,
		".github/scripts/post.sh: can post a check run; only " + ReviewCheckFile + ` may, or it could post "review"`,
	}, reviewGateProblems(t, files))
}

type fakeReview struct {
	Login  string
	Type   string
	State  string
	Commit string
}

// fakePR is an open pull request the verdict script lists.
type fakePR struct {
	Number  int
	Author  string
	Head    string       // headSHA when empty
	Reviews []fakeReview // oldest first
}

// verdictCase is what the verdict script reads through a fake gh.
type verdictCase struct {
	PRs         []fakePR
	Permissions map[string]string // repository role by login
	Checks      []string          // earlier review check runs on the head, oldest first: success, failure or pending
	FailOn      string            // an endpoint part on which gh fails
}

const (
	headSHA  = "1111111111111111111111111111111111111111"
	olderSHA = "2222222222222222222222222222222222222222"
)

// fakeGH answers gh api from files named after the endpoint, applies --jq as
// gh does, records each POST in $FAKE/posted and fails on $FAIL_ON.
const fakeGH = `#!/usr/bin/env bash
set -euo pipefail
shift
method=GET jq_expr="" endpoint=""
fields=()
while [ $# -gt 0 ]; do
  case "$1" in
    -X) method=$2; shift 2 ;;
    --jq) jq_expr=$2; shift 2 ;;
    --paginate) shift ;;
    -f) fields+=("$2"); shift 2 ;;
    *) endpoint=$1; shift ;;
  esac
done
if [ -n "${FAIL_ON:-}" ] && [[ "$endpoint" == *"$FAIL_ON"* ]]; then echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi
if [ "$method" = POST ]; then printf '%s\n' "$endpoint" "${fields[@]}" >>"$FAKE/posted"; echo '{}'; exit 0; fi
file="$FAKE/$(printf '%s' "$endpoint" | tr '/?&=' '____').json"
[ -f "$file" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
if [ -n "$jq_expr" ]; then jq -r "$jq_expr" "$file"; else cat "$file"; fi
`

var endpointFile = strings.NewReplacer("/", "_", "?", "_", "&", "_", "=", "_")

func writeJSON(t *testing.T, dir, endpoint string, values ...any) {
	t.Helper()
	var body strings.Builder
	for _, value := range values {
		raw, err := json.Marshal(value)
		require.NoError(t, err)
		body.Write(raw)
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, endpointFile.Replace(endpoint)+".json"), []byte(body.String()), 0o600))
}

// twoPages splits items over two pages, in order, as --paginate prints them.
func twoPages(items []any) (first, second []any) {
	half := (len(items) + 1) / 2
	return append([]any{}, items[:half]...), append([]any{}, items[half:]...)
}

// writeFixtures writes every endpoint the verdict script reads for c.
func writeFixtures(t *testing.T, dir string, c verdictCase) {
	t.Helper()
	pulls := []any{map[string]any{"number": 1, "user": map[string]any{"login": "other"}, "head": map[string]any{"sha": olderSHA}}}
	for _, pr := range c.PRs {
		head := pr.Head
		if head == "" {
			head = headSHA
		}
		pulls = append(pulls, map[string]any{"number": pr.Number, "user": map[string]any{"login": pr.Author}, "head": map[string]any{"sha": head}})
		var reviews []any
		for _, review := range pr.Reviews {
			reviews = append(reviews, map[string]any{"user": map[string]any{"login": review.Login, "type": review.Type}, "state": review.State, "commit_id": review.Commit})
		}
		first, second := twoPages(reviews)
		writeJSON(t, dir, fmt.Sprintf("repos/acme/app/pulls/%d/reviews", pr.Number), first, second)
	}
	first, second := twoPages(pulls)
	writeJSON(t, dir, "repos/acme/app/pulls?state=open&per_page=100", first, second)
	for login, role := range c.Permissions {
		writeJSON(t, dir, "repos/acme/app/collaborators/"+login+"/permission", map[string]any{"permission": role, "role_name": "custom-" + role})
	}
	runs := []any{map[string]any{"id": 1, "status": "completed", "conclusion": "success", "app": map[string]any{"slug": "someone-else"}}}
	for i, check := range c.Checks {
		run := map[string]any{"id": 100 - len(c.Checks) + i, "status": "completed", "conclusion": check, "app": map[string]any{"slug": "github-actions"}}
		if check == "pending" {
			run["status"], run["conclusion"] = "queued", nil
		}
		runs = append(runs, run)
	}
	// Oldest first: GitHub promises no order, so the script must sort by id.
	writeJSON(t, dir, "repos/acme/app/commits/"+headSHA+"/check-runs?check_name=review&filter=all&per_page=100", map[string]any{"check_runs": runs})
}

// runVerdict runs review-check.yml's script from this repository for c and
// returns the fields of the check run it posted (nil for none) and its error.
func runVerdict(t *testing.T, c verdictCase) (map[string]string, string, error) {
	t.Helper()
	for _, tool := range []string{"bash", "jq"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s is not installed; the GitHub runner has it", tool)
		}
	}
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	workflow, err := ciscan.Load(root, ReviewCheckFile)
	require.NoError(t, err)
	steps := workflow.Jobs["verdict"].Steps
	require.Len(t, steps, 1)
	step := steps[0]

	dir := t.TempDir()
	writeFixtures(t, dir, c)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "gh"), []byte(fakeGH), 0o700)) //nolint:gosec // an executable fake gh in a temp directory

	cmd := exec.Command("bash", "--noprofile", "--norc", "-c", step.Run) //nolint:gosec // the repository's own workflow script, run against a fake gh
	cmd.Env = append(os.Environ(), "PATH="+dir+string(os.PathListSeparator)+os.Getenv("PATH"), "FAKE="+dir,
		"FAIL_ON="+c.FailOn, "REPO=acme/app", "HEAD_SHA="+headSHA, "BOT="+step.Env["BOT"])
	out, runErr := cmd.CombinedOutput()
	return postedFields(t, filepath.Join(dir, "posted")), string(out), runErr
}

func postedFields(t *testing.T, path string) map[string]string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil
	}
	require.NoError(t, err)
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	require.Equal(t, "repos/acme/app/check-runs", lines[0])
	fields := map[string]string{}
	for _, line := range lines[1:] {
		key, value, _ := strings.Cut(line, "=")
		fields[key] = value
	}
	return fields
}

// conclusion is the check the script posted for c: success, failure,
// pending (queued) or "" for none. The run itself must succeed.
func conclusion(t *testing.T, c verdictCase) string {
	t.Helper()
	fields, out, err := runVerdict(t, c)
	require.NoError(t, err, out)
	if fields == nil {
		return ""
	}
	assert.Equal(t, "review", fields["name"], out)
	assert.Equal(t, headSHA, fields["head_sha"], out)
	if fields["status"] == "queued" {
		assert.NotContains(t, fields, "conclusion", out)
		return "pending"
	}
	assert.Equal(t, "completed", fields["status"], out)
	return fields["conclusion"]
}

func botReview(state, commit string) fakeReview {
	return fakeReview{Login: ReviewBot, Type: "Bot", State: state, Commit: commit}
}

func personReview(login, state, commit string) fakeReview {
	return fakeReview{Login: login, Type: "User", State: state, Commit: commit}
}

// onePR is a pull request #7 by author with these reviews.
func onePR(author string, reviews ...fakeReview) verdictCase {
	return verdictCase{PRs: []fakePR{{Number: 7, Author: author, Reviews: reviews}}}
}

// @scenario "The review check passes only on the Laze bot's approval of the head commit"
func TestReviewCheckPassesOnTheBotsApprovalOfTheHead(t *testing.T) {
	author := "contributor"
	assert.Equal(t, "success", conclusion(t, onePR(author,
		botReview("CHANGES_REQUESTED", olderSHA), botReview("APPROVED", headSHA), botReview("COMMENTED", headSHA), personReview("maintainer", "COMMENTED", headSHA),
	)), "comments after the approval change nothing")
	assert.Equal(t, "failure", conclusion(t, onePR(author, botReview("APPROVED", headSHA), botReview("CHANGES_REQUESTED", headSHA))),
		"the bot's latest verdict on the head wins")
	assert.Empty(t, conclusion(t, onePR(author, botReview("APPROVED", olderSHA))), "an approval of an older commit leaves the new head pending")
	assert.Empty(t, conclusion(t, onePR(author, personReview("maintainer", "APPROVED", headSHA))), "a person's approval does not stand in for the bot's")
}

// @scenario "A comment or a verdict on an older commit never turns the review check red"
func TestReviewCheckStaysPendingWithoutAVerdictOnTheHead(t *testing.T) {
	cases := map[string][]fakeReview{
		"no review":                         nil,
		"only comments":                     {personReview("coderabbit", "COMMENTED", headSHA), botReview("COMMENTED", headSHA)},
		"changes requested on an older one": {botReview("CHANGES_REQUESTED", olderSHA), personReview("maintainer", "COMMENTED", headSHA)},
	}
	for name, reviews := range cases {
		for _, checks := range [][]string{nil, {"pending"}} {
			c := onePR("contributor", reviews...)
			c.Checks = checks
			fields, out, err := runVerdict(t, c)
			require.NoError(t, err, out)
			assert.Nil(t, fields, name)
			assert.Contains(t, out, "the check stays pending", name)
		}
	}
}

// @scenario "A dismissed verdict puts the review check back to pending"
func TestReviewCheckResetsADismissedVerdict(t *testing.T) {
	dismissed := onePR("contributor", botReview("DISMISSED", headSHA))
	for _, earlier := range [][]string{{"success"}, {"failure"}, {"success", "failure"}, {"failure", "success"}} {
		dismissed.Checks = earlier
		assert.Equal(t, "pending", conclusion(t, dismissed), "a pass or a fail must not outlive its verdict: %v", earlier)
	}
	dismissed.Checks = []string{"success", "pending"}
	assert.Empty(t, conclusion(t, dismissed), "a check already pending stays as it is")
	dismissed.Checks = nil
	assert.Empty(t, conclusion(t, dismissed), "with no earlier check there is nothing to reset")

	laterDismissed := onePR("contributor", botReview("APPROVED", headSHA), botReview("DISMISSED", headSHA))
	laterDismissed.Checks = []string{"failure"}
	assert.Equal(t, "success", conclusion(t, laterDismissed), "a dismissed later request for changes leaves the approval standing")

	// The bot approves, then dismisses its own earlier request for changes.
	cleanup := onePR("contributor", botReview("DISMISSED", olderSHA), botReview("DISMISSED", headSHA), botReview("APPROVED", headSHA))
	cleanup.Checks = []string{"failure", "success"}
	assert.Equal(t, "success", conclusion(t, cleanup), "dismissing older requests for changes after an approval keeps the head green")
}

// @scenario "Pull requests with the head and no verdict of their own do not hold it back"
func TestReviewCheckJudgesEveryPullRequestWithTheHead(t *testing.T) {
	approved := fakePR{Number: 7, Author: "contributor", Reviews: []fakeReview{botReview("APPROVED", headSHA)}}
	unreviewed := fakePR{Number: 8, Author: "stacker"}
	asked := fakePR{Number: 9, Author: "stacker", Reviews: []fakeReview{botReview("CHANGES_REQUESTED", headSHA)}}
	moved := fakePR{Number: 10, Author: "stacker", Head: olderSHA, Reviews: []fakeReview{botReview("CHANGES_REQUESTED", olderSHA)}}

	assert.Equal(t, "success", conclusion(t, verdictCase{PRs: []fakePR{approved, unreviewed, moved}}),
		"a second pull request with no verdict, and one that moved on, do not revoke the pass")
	assert.Equal(t, "success", conclusion(t, verdictCase{PRs: []fakePR{approved, {Number: 8, Author: "stacker", Reviews: approved.Reviews}}}))
	assert.Equal(t, "failure", conclusion(t, verdictCase{PRs: []fakePR{approved, asked}}), "a request for changes on any of them fails the head")
	gone := verdictCase{PRs: []fakePR{unreviewed}, Checks: []string{"success"}}
	assert.Equal(t, "pending", conclusion(t, gone), "with no verdict left on any of them the pass is reset")
}

// @scenario "A review of a commit that is no longer the head posts nothing"
func TestReviewCheckIgnoresAnOldHead(t *testing.T) {
	fields, out, err := runVerdict(t, verdictCase{PRs: []fakePR{{Number: 7, Author: "contributor", Head: olderSHA, Reviews: []fakeReview{botReview("APPROVED", headSHA)}}}})
	require.NoError(t, err, out)
	assert.Nil(t, fields)
	assert.Contains(t, out, "no open pull request has head "+headSHA)
}

// @scenario "A failing GitHub call fails the run and posts nothing"
func TestReviewCheckFailsOnAGitHubError(t *testing.T) {
	c := onePR(ReviewBot, personReview("writer", "APPROVED", headSHA))
	c.Permissions = map[string]string{"writer": "write"}
	require.Equal(t, "success", conclusion(t, c))
	for _, endpoint := range []string{"pulls?state=open", "/reviews", "/permission", "check-runs"} {
		failing := c
		failing.FailOn = endpoint
		fields, out, err := runVerdict(t, failing)
		require.Error(t, err, "%s: %s", endpoint, out)
		assert.Nil(t, fields, endpoint)
	}

	revoke := onePR("contributor", botReview("DISMISSED", headSHA))
	revoke.Checks = []string{"success"}
	revoke.FailOn = "commits/"
	fields, out, err := runVerdict(t, revoke)
	require.Error(t, err, "a failed read of the earlier checks fails the run: %s", out)
	assert.Nil(t, fields)
}

// @scenario "On a pull request the Laze bot opened, the review check passes only on a writer's approval of the head commit"
func TestReviewCheckPassesOnAWritersApprovalOfTheBotsPullRequest(t *testing.T) {
	// .permission: maintain and custom roles built on write show as write, triage as read.
	permissions := map[string]string{"admin": "admin", "maintainer": "write", "custom": "write", "writer": "write", "reader": "read", "triager": "read"}
	for _, login := range []string{"admin", "maintainer", "custom", "writer"} {
		c := onePR(ReviewBot, botReview("COMMENTED", headSHA), personReview(login, "APPROVED", headSHA),
			personReview("reader", "CHANGES_REQUESTED", headSHA), personReview("writer", "COMMENTED", headSHA))
		c.Permissions = permissions
		assert.Equal(t, "success", conclusion(t, c), login)
	}
	for _, login := range []string{"reader", "triager", "stranger"} {
		c := onePR(ReviewBot, personReview(login, "APPROVED", headSHA))
		c.Permissions = permissions
		assert.Empty(t, conclusion(t, c), login+" has no write access; a 404 for a stranger counts as none")
	}
	strangerFirst := onePR(ReviewBot, personReview("writer", "APPROVED", headSHA), personReview("stranger", "APPROVED", headSHA))
	strangerFirst.Permissions = permissions
	assert.Equal(t, "success", conclusion(t, strangerFirst), "a stranger's 404 is skipped, not a failed run")
	own := onePR(ReviewBot, botReview("APPROVED", headSHA))
	own.Permissions = map[string]string{ReviewBot: "write"}
	assert.Empty(t, conclusion(t, own), "the bot cannot pass its own pull request, whatever its permission")

	later := onePR(ReviewBot, personReview("writer", "APPROVED", headSHA), personReview("admin", "CHANGES_REQUESTED", headSHA))
	later.Permissions = permissions
	assert.Equal(t, "failure", conclusion(t, later), "a writer's later request for changes wins")

	older := onePR(ReviewBot, personReview("writer", "APPROVED", olderSHA))
	older.Permissions = permissions
	assert.Empty(t, conclusion(t, older), "an approval of an older commit leaves the new head pending")
}

// @scenario "Dependabot and release-please pull requests get the bot's review like any other"
func TestReviewCheckTreatsBotOpenedDependencyPullRequestsLikeAnyOther(t *testing.T) {
	for _, author := range []string{"dependabot[bot]", "release-please[bot]"} {
		assert.Equal(t, "success", conclusion(t, onePR(author, botReview("APPROVED", headSHA))), author)
		person := onePR(author, personReview("writer", "APPROVED", headSHA))
		person.Permissions = map[string]string{"writer": "write"}
		assert.Empty(t, conclusion(t, person), author+": only the Laze bot's approval passes it")
	}
}
