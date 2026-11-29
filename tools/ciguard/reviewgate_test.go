package ciguard

import (
	"bufio"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

const goodReviewEvent = `name: review event
on:
  pull_request_review:
    types: [submitted]
permissions: {}
jobs:
  review-event:
    runs-on: ubuntu-latest
    steps:
      - run: echo submitted
`

const goodReviewCheck = `name: review check
on:
  workflow_run:
    workflows: [review event]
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
        run: echo "$HEAD_SHA $BOT"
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

	for _, types := range []string{"[submitted, dismissed]", "[submitted, edited]", "[edited]"} {
		extra := replaced(t, goodReviewEvent, "[submitted]", types)
		onlyProblem(t, map[string]string{ReviewEventFile: extra}, "must list types [submitted] only")
	}

	token := replaced(t, goodReviewEvent, "permissions: {}\n", "permissions:\n  pull-requests: read\n")
	onlyProblem(t, map[string]string{ReviewEventFile: token}, "job review-event must have permissions: {}")
}

// @scenario "A missing or unchained review workflow is reported"
func TestReviewGateReportsAMissingOrUnchainedWorkflow(t *testing.T) {
	for _, rel := range []string{ReviewEventFile, ReviewCheckFile} {
		assert.Equal(t, []string{rel + ": missing, so nothing posts the required review check"},
			reviewGateProblems(t, reviewFiles(map[string]string{rel: ""})))
	}

	renamed := replaced(t, goodReviewEvent, "name: review event", "name: reviews")
	onlyProblem(t, map[string]string{ReviewEventFile: renamed}, `must be named "review event"`)

	unchained := replaced(t, goodReviewCheck, "[review event]", "[ci]")
	onlyProblem(t, map[string]string{ReviewCheckFile: unchained}, "must list workflows [review event] and types [completed]")

	unpinned := replaced(t, goodReviewCheck, "github.event.workflow_run.head_sha", "github.sha")
	onlyProblem(t, map[string]string{ReviewCheckFile: unpinned}, "HEAD_SHA to ${{ github.event.workflow_run.head_sha }}")

	otherBot := replaced(t, goodReviewCheck, "BOT: laze-agents[bot]", "BOT: someone-else[bot]")
	onlyProblem(t, map[string]string{ReviewCheckFile: otherBot}, "BOT to laze-agents[bot]")

	exitZero := replaced(t, goodReviewCheck, `run: echo "$HEAD_SHA $BOT"`, "run: exit 0")
	onlyProblem(t, map[string]string{ReviewCheckFile: exitZero}, "whose script reads both")
}

// @scenario "A review workflow that checks out code, uses an action, reads a secret or holds more access is reported"
func TestReviewGateReportsAnUnsafeWorkflow(t *testing.T) {
	steps := "    steps:\n"
	checkout := replaced(t, goodReviewCheck, steps, steps+"      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v6\n")
	onlyProblem(t, map[string]string{ReviewCheckFile: checkout}, "job verdict uses actions/checkout@")

	action := replaced(t, goodReviewEvent, steps, steps+"      - uses: actions/github-script@ed597411d8f924073f98dfc5c65a23a2325f34cd # v8\n")
	onlyProblem(t, map[string]string{ReviewEventFile: action}, "job review-event uses actions/github-script@")

	ghCheckout := replaced(t, goodReviewCheck, `run: echo "$HEAD_SHA $BOT"`, `run: gh pr checkout "$HEAD_SHA" && echo "$BOT"`)
	onlyProblem(t, map[string]string{ReviewCheckFile: ghCheckout}, "job verdict checks out code")

	for _, secret := range []string{"${{ secrets.BOT_TOKEN }}", "${{ secrets['BOT_TOKEN'] }}"} {
		withSecret := replaced(t, goodReviewCheck, "${{ github.token }}", secret)
		onlyProblem(t, map[string]string{ReviewCheckFile: withSecret}, ReviewCheckFile+": reads a secret")
	}

	write := replaced(t, goodReviewCheck, "pull-requests: read", "pull-requests: write")
	onlyProblem(t, map[string]string{ReviewCheckFile: write}, "permissions must be exactly checks: write, contents: read, pull-requests: read")

	inline := replaced(t, goodReviewCheck, `run: echo "$HEAD_SHA $BOT"`, `run: echo "$HEAD_SHA $BOT ${{ github.event.workflow_run.head_branch }}"`)
	onlyProblem(t, map[string]string{ReviewCheckFile: inline}, "puts an expression in a run script")
}

type fakeReview struct {
	Login  string
	Type   string
	State  string
	Commit string
}

// verdictCase is one pull request the verdict script reads through a fake gh.
type verdictCase struct {
	Author      string
	Head        string            // the pull request's head now; headSHA when empty
	Fork        bool              // the run lists no pull request
	Reviews     []fakeReview      // oldest first
	Permissions map[string]string // repository permission by login
}

const (
	headSHA  = "1111111111111111111111111111111111111111"
	olderSHA = "2222222222222222222222222222222222222222"
)

// fakeGH answers gh api from files named after the endpoint, applies --jq as
// gh does, and records each POST in $FAKE/posted.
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

// runVerdict runs review-check.yml's script from this repository for c and
// returns the fields of the check run it posted, nil when it posted none.
func runVerdict(t *testing.T, c verdictCase) (map[string]string, string) {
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
	head := c.Head
	if head == "" {
		head = headSHA
	}
	writeJSON(t, dir, "repos/acme/app/pulls/7", map[string]any{"head": map[string]any{"sha": head}, "user": map[string]any{"login": c.Author}})
	writeJSON(t, dir, "repos/acme/app/pulls?state=open&per_page=100",
		[]any{map[string]any{"number": 6, "head": map[string]any{"sha": olderSHA}}},
		[]any{map[string]any{"number": 7, "head": map[string]any{"sha": head}}})
	pages := [2][]any{{}, {}} // --paginate prints one array per page, in order
	for i, review := range c.Reviews {
		page := min(1, 2*i/max(1, len(c.Reviews)))
		pages[page] = append(pages[page], map[string]any{
			"user": map[string]any{"login": review.Login, "type": review.Type}, "state": review.State, "commit_id": review.Commit,
		})
	}
	writeJSON(t, dir, "repos/acme/app/pulls/7/reviews", pages[0], pages[1])
	for login, permission := range c.Permissions {
		writeJSON(t, dir, "repos/acme/app/collaborators/"+login+"/permission", map[string]any{"permission": permission})
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "gh"), []byte(fakeGH), 0o700)) //nolint:gosec // an executable fake gh in a temp directory

	number := "7"
	if c.Fork {
		number = ""
	}
	cmd := exec.Command("bash", "--noprofile", "--norc", "-c", step.Run) //nolint:gosec // the repository's own workflow script, run against a fake gh
	cmd.Env = append(os.Environ(), "PATH="+dir+string(os.PathListSeparator)+os.Getenv("PATH"), "FAKE="+dir,
		"REPO=acme/app", "PR_NUMBER="+number, "HEAD_SHA="+headSHA, "BOT="+step.Env["BOT"])
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "the verdict never fails its own run: %s", out)
	return postedFields(t, filepath.Join(dir, "posted")), string(out)
}

func postedFields(t *testing.T, path string) map[string]string {
	t.Helper()
	file, err := os.Open(path)
	if os.IsNotExist(err) {
		return nil
	}
	require.NoError(t, err)
	defer func() { _ = file.Close() }()
	fields := map[string]string{}
	scanner := bufio.NewScanner(file)
	require.True(t, scanner.Scan())
	require.Equal(t, "repos/acme/app/check-runs", scanner.Text())
	for scanner.Scan() {
		key, value, _ := strings.Cut(scanner.Text(), "=")
		fields[key] = value
	}
	return fields
}

func conclusion(t *testing.T, c verdictCase) string {
	t.Helper()
	fields, out := runVerdict(t, c)
	if fields == nil {
		return ""
	}
	assert.Equal(t, "review", fields["name"], out)
	assert.Equal(t, headSHA, fields["head_sha"], out)
	assert.Equal(t, "completed", fields["status"], out)
	return fields["conclusion"]
}

func botReview(state, commit string) fakeReview {
	return fakeReview{Login: ReviewBot, Type: "Bot", State: state, Commit: commit}
}

func personReview(login, state, commit string) fakeReview {
	return fakeReview{Login: login, Type: "User", State: state, Commit: commit}
}

// @scenario "The review check passes only on the Laze bot's approval of the head commit"
func TestReviewCheckPassesOnTheBotsApprovalOfTheHead(t *testing.T) {
	author := "contributor"
	assert.Equal(t, "success", conclusion(t, verdictCase{Author: author, Reviews: []fakeReview{
		botReview("CHANGES_REQUESTED", olderSHA), botReview("APPROVED", headSHA), botReview("COMMENTED", headSHA), personReview("maintainer", "COMMENTED", headSHA),
	}}), "comments after the approval change nothing")
	assert.Equal(t, "failure", conclusion(t, verdictCase{Author: author, Reviews: []fakeReview{
		botReview("APPROVED", headSHA), botReview("CHANGES_REQUESTED", headSHA),
	}}), "the bot's latest verdict on the head wins")
	assert.Empty(t, conclusion(t, verdictCase{Author: author, Reviews: []fakeReview{botReview("APPROVED", olderSHA)}}),
		"an approval of an older commit leaves the new head pending")
	assert.Empty(t, conclusion(t, verdictCase{Author: author, Reviews: []fakeReview{personReview("maintainer", "APPROVED", headSHA)}}),
		"a person's approval does not stand in for the bot's")
	assert.Equal(t, "success", conclusion(t, verdictCase{Author: author, Fork: true, Reviews: []fakeReview{botReview("APPROVED", headSHA)}}),
		"a fork's run finds its pull request by the head commit")
}

// @scenario "A comment or a verdict on an older commit never turns the review check red"
func TestReviewCheckStaysPendingWithoutAVerdictOnTheHead(t *testing.T) {
	author := "contributor"
	cases := map[string][]fakeReview{
		"no review":                         nil,
		"only comments":                     {personReview("coderabbit", "COMMENTED", headSHA), botReview("COMMENTED", headSHA)},
		"changes requested on an older one": {botReview("CHANGES_REQUESTED", olderSHA), personReview("maintainer", "COMMENTED", headSHA)},
		"a dismissed approval":              {botReview("APPROVED", headSHA), botReview("DISMISSED", headSHA)},
	}
	for name, reviews := range cases {
		fields, out := runVerdict(t, verdictCase{Author: author, Reviews: reviews})
		assert.Nil(t, fields, name)
		assert.Contains(t, out, "the check stays pending", name)
	}
}

// @scenario "A review of a commit that is no longer the head posts nothing"
func TestReviewCheckIgnoresAnOldHead(t *testing.T) {
	fields, out := runVerdict(t, verdictCase{Author: "contributor", Head: olderSHA, Reviews: []fakeReview{botReview("APPROVED", headSHA)}})
	assert.Nil(t, fields)
	assert.Contains(t, out, "moved on from "+headSHA)

	fields, out = runVerdict(t, verdictCase{Author: "contributor", Head: olderSHA, Fork: true, Reviews: []fakeReview{botReview("APPROVED", headSHA)}})
	assert.Nil(t, fields, "a fork run whose head no open pull request has posts nothing")
	assert.Contains(t, out, "no open pull request has head")
}

// @scenario "On a pull request the Laze bot opened, the review check passes only on a writer's approval of the head commit"
func TestReviewCheckPassesOnAWritersApprovalOfTheBotsPullRequest(t *testing.T) {
	permissions := map[string]string{"admin": "admin", "maintainer": "maintain", "writer": "write", "reader": "read", "triager": "triage"}
	for _, login := range []string{"admin", "maintainer", "writer"} {
		assert.Equal(t, "success", conclusion(t, verdictCase{Author: ReviewBot, Permissions: permissions, Reviews: []fakeReview{
			botReview("COMMENTED", headSHA), personReview(login, "APPROVED", headSHA), personReview("reader", "CHANGES_REQUESTED", headSHA),
			personReview("writer", "COMMENTED", headSHA),
		}}), login)
	}
	for _, login := range []string{"reader", "triager", "stranger"} {
		assert.Empty(t, conclusion(t, verdictCase{Author: ReviewBot, Permissions: permissions, Reviews: []fakeReview{personReview(login, "APPROVED", headSHA)}}),
			login+" has no write access")
	}
	botWrites := map[string]string{ReviewBot: "write"}
	assert.Empty(t, conclusion(t, verdictCase{Author: ReviewBot, Permissions: botWrites, Reviews: []fakeReview{botReview("APPROVED", headSHA)}}),
		"the bot cannot pass its own pull request, whatever its permission")
	assert.Equal(t, "failure", conclusion(t, verdictCase{Author: ReviewBot, Permissions: permissions, Reviews: []fakeReview{
		personReview("writer", "APPROVED", headSHA), personReview("admin", "CHANGES_REQUESTED", headSHA),
	}}), "a writer's later request for changes wins")
	assert.Empty(t, conclusion(t, verdictCase{Author: ReviewBot, Permissions: permissions, Reviews: []fakeReview{personReview("writer", "APPROVED", olderSHA)}}),
		"an approval of an older commit leaves the new head pending")
}

// @scenario "Dependabot and release-please pull requests get the bot's review like any other"
func TestReviewCheckTreatsBotOpenedDependencyPullRequestsLikeAnyOther(t *testing.T) {
	permissions := map[string]string{"writer": "write"}
	for _, author := range []string{"dependabot[bot]", "release-please[bot]"} {
		assert.Equal(t, "success", conclusion(t, verdictCase{Author: author, Permissions: permissions, Reviews: []fakeReview{botReview("APPROVED", headSHA)}}), author)
		assert.Empty(t, conclusion(t, verdictCase{Author: author, Permissions: permissions, Reviews: []fakeReview{personReview("writer", "APPROVED", headSHA)}}),
			author+": only the Laze bot's approval passes it")
	}
}
