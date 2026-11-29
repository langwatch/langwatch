package ciguard

import (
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

const goodReviewGate = `on:
  pull_request_review:
    types: [submitted, dismissed]
permissions: {}
jobs:
  review:
    name: review
    runs-on: ubuntu-latest
    permissions:
      pull-requests: read
    steps:
      - env:
          GH_TOKEN: ${{ github.token }}
          HEAD_SHA: ${{ github.event.pull_request.head.sha }}
          AUTHOR: ${{ github.event.pull_request.user.login }}
          BOT: laze-agents[bot]
        run: echo "$HEAD_SHA"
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
	for rel, body := range files {
		path := filepath.Join(root, rel)
		require.NoError(t, os.MkdirAll(filepath.Dir(path), 0o750))
		require.NoError(t, os.WriteFile(path, []byte(body), 0o600))
	}
	require.NoError(t, os.MkdirAll(filepath.Join(root, ciscan.WorkflowDir), 0o750))
	problems, err := ReviewGate(root)
	require.NoError(t, err)
	return problems
}

func withGate(gate string) map[string]string {
	return map[string]string{ReviewGateFile: gate, PRWorkflowFile: pushWorkflow}
}

func replaced(t *testing.T, s, old, next string) string {
	t.Helper()
	require.Contains(t, s, old)
	return strings.Replace(s, old, next, 1)
}

// @scenario "Only the review gate posts the required review check, on a review"
func TestReviewGateHoldsOnThisRepository(t *testing.T) {
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	problems, err := ReviewGate(root)
	require.NoError(t, err)
	assert.Empty(t, problems)
	assert.Empty(t, reviewGateProblems(t, withGate(goodReviewGate)))
}

// @scenario "A review check that a push starts is reported"
func TestReviewGateReportsAPushTimeReviewCheck(t *testing.T) {
	placeholder := pushWorkflow + "  review:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo placeholder\n"
	problems := reviewGateProblems(t, map[string]string{ReviewGateFile: goodReviewGate, PRWorkflowFile: placeholder})
	require.Len(t, problems, 1)
	assert.Contains(t, problems[0], PRWorkflowFile+": job review posts a \"review\" check")

	renamed := pushWorkflow + "  gate:\n    name: review\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo placeholder\n"
	problems = reviewGateProblems(t, map[string]string{ReviewGateFile: goodReviewGate, PRWorkflowFile: renamed})
	require.Len(t, problems, 1, "a job named review under another key is reported too")

	onPush := replaced(t, goodReviewGate, "on:\n", "on:\n  pull_request:\n    types: [synchronize]\n")
	problems = reviewGateProblems(t, withGate(onPush))
	require.Len(t, problems, 1)
	assert.Contains(t, problems[0], "starts on pull_request; it must start on pull_request_review only")

	noDismissed := replaced(t, goodReviewGate, "[submitted, dismissed]", "[submitted]")
	problems = reviewGateProblems(t, withGate(noDismissed))
	require.Len(t, problems, 1, "a dismissed approval must re-run the gate")
	assert.Contains(t, problems[0], "must list types submitted and dismissed")
}

// @scenario "A missing review gate or review job is reported"
func TestReviewGateReportsAMissingGate(t *testing.T) {
	problems := reviewGateProblems(t, map[string]string{PRWorkflowFile: pushWorkflow})
	assert.Equal(t, []string{ReviewGateFile + ": missing, so nothing posts the required review check"}, problems)

	renamed := replaced(t, goodReviewGate, "    name: review\n", "    name: review gate\n")
	problems = reviewGateProblems(t, withGate(renamed))
	require.Len(t, problems, 1)
	assert.Contains(t, problems[0], `needs a job "review" named "review"`)

	unpinned := replaced(t, goodReviewGate, "github.event.pull_request.head.sha", "github.sha")
	problems = reviewGateProblems(t, withGate(unpinned))
	require.Len(t, problems, 1, "a gate that does not compare against the head commit is reported")
	assert.Contains(t, problems[0], "HEAD_SHA to ${{ github.event.pull_request.head.sha }}")

	otherBot := replaced(t, goodReviewGate, "BOT: laze-agents[bot]", "BOT: someone-else[bot]")
	problems = reviewGateProblems(t, withGate(otherBot))
	require.Len(t, problems, 1, "a gate that trusts another bot is reported")
}

// @scenario "A review gate that checks out code, reads a secret or can write is reported"
func TestReviewGateReportsAnUnsafeGate(t *testing.T) {
	checkout := replaced(t, goodReviewGate, "    steps:\n", "    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v6\n")
	problems := reviewGateProblems(t, withGate(checkout))
	require.Len(t, problems, 1)
	assert.Contains(t, problems[0], "job review checks out code")

	ghCheckout := replaced(t, goodReviewGate, `run: echo "$HEAD_SHA"`, `run: gh pr checkout "$PR"`)
	problems = reviewGateProblems(t, withGate(ghCheckout))
	require.Len(t, problems, 1)
	assert.Contains(t, problems[0], "job review checks out code")

	secret := replaced(t, goodReviewGate, "${{ github.token }}", "${{ secrets.BOT_TOKEN }}")
	problems = reviewGateProblems(t, withGate(secret))
	assert.Equal(t, []string{ReviewGateFile + ": reads a secret; the review gate uses github.token only"}, problems)

	write := replaced(t, goodReviewGate, "pull-requests: read", "pull-requests: write")
	problems = reviewGateProblems(t, withGate(write))
	require.Len(t, problems, 1)
	assert.Contains(t, problems[0], "permissions must be exactly pull-requests: read")

	inline := replaced(t, goodReviewGate, `run: echo "$HEAD_SHA"`, `run: echo "${{ github.event.review.body }}"`)
	problems = reviewGateProblems(t, withGate(inline))
	require.Len(t, problems, 1)
	assert.Contains(t, problems[0], "puts an expression in a run script")
}

type fakeReview struct {
	Login       string
	Type        string
	Association string
	State       string
	Commit      string
}

const (
	headSHA  = "1111111111111111111111111111111111111111"
	olderSHA = "2222222222222222222222222222222222222222"
)

// runReviewGate runs the review job's script from this repository's
// review-gate.yml against a fake gh that lists the given reviews, split over
// two pages as --paginate prints them, and reports whether the check passed.
func runReviewGate(t *testing.T, author string, reviews []fakeReview) (bool, string) {
	t.Helper()
	for _, tool := range []string{"bash", "jq"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s is not installed; the GitHub runner has it", tool)
		}
	}
	root, err := ciscan.RepoRoot(".")
	require.NoError(t, err)
	workflow, err := ciscan.Load(root, ReviewGateFile)
	require.NoError(t, err)
	steps := workflow.Jobs[ReviewCheck].Steps
	require.Len(t, steps, 1)
	step := steps[0]

	var pages [2][]map[string]any
	for i, review := range reviews {
		pages[i%2] = append(pages[i%2], map[string]any{
			"user":               map[string]any{"login": review.Login, "type": review.Type},
			"author_association": review.Association,
			"state":              review.State,
			"commit_id":          review.Commit,
		})
	}
	dir := t.TempDir()
	var listing strings.Builder
	for _, page := range pages {
		if page == nil {
			page = []map[string]any{}
		}
		raw, err := json.Marshal(page)
		require.NoError(t, err)
		listing.Write(raw)
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "reviews.json"), []byte(listing.String()), 0o600))
	gh := "#!/bin/sh\n[ \"$1 $2 $3\" = \"api --paginate repos/acme/app/pulls/7/reviews\" ] || exit 64\ncat \"$REVIEWS\"\n"
	require.NoError(t, os.WriteFile(filepath.Join(dir, "gh"), []byte(gh), 0o700)) //nolint:gosec // an executable fake gh in a temp directory

	cmd := exec.Command("bash", "--noprofile", "--norc", "-c", step.Run) //nolint:gosec // the repository's own workflow script, run against a fake gh
	cmd.Env = append(os.Environ(),
		"PATH="+dir+string(os.PathListSeparator)+os.Getenv("PATH"),
		"REVIEWS="+filepath.Join(dir, "reviews.json"),
		"REPO=acme/app", "PR=7", "HEAD_SHA="+headSHA, "AUTHOR="+author, "BOT="+step.Env["BOT"])
	out, err := cmd.CombinedOutput()
	if err != nil {
		var exit *exec.ExitError
		require.ErrorAs(t, err, &exit, string(out))
		require.Equal(t, 1, exit.ExitCode(), string(out))
		return false, string(out)
	}
	return true, string(out)
}

func botReview(state, commit string) fakeReview {
	return fakeReview{Login: ReviewBot, Type: "Bot", Association: "NONE", State: state, Commit: commit}
}

func personReview(association, state, commit string) fakeReview {
	return fakeReview{Login: "maintainer", Type: "User", Association: association, State: state, Commit: commit}
}

// @scenario "The review check passes only on the Laze bot's approval of the head commit"
func TestReviewGatePassesOnTheBotsApprovalOfTheHead(t *testing.T) {
	author := "contributor"
	passed, out := runReviewGate(t, author, []fakeReview{botReview("CHANGES_REQUESTED", olderSHA), botReview("APPROVED", headSHA), personReview("MEMBER", "COMMENTED", headSHA)})
	assert.True(t, passed, out)

	passed, out = runReviewGate(t, author, nil)
	assert.False(t, passed)
	assert.Contains(t, out, "::error title=review::No review from laze-agents[bot] yet.")

	passed, out = runReviewGate(t, author, []fakeReview{botReview("APPROVED", olderSHA)})
	assert.False(t, passed, "an approval of an older commit does not count")
	assert.Contains(t, out, "a new push needs a new approval")

	passed, out = runReviewGate(t, author, []fakeReview{botReview("APPROVED", headSHA), botReview("CHANGES_REQUESTED", headSHA)})
	assert.False(t, passed, "the bot's latest verdict wins")
	assert.Contains(t, out, "The latest review from laze-agents[bot] is CHANGES_REQUESTED")

	passed, _ = runReviewGate(t, author, []fakeReview{botReview("DISMISSED", headSHA)})
	assert.False(t, passed, "a dismissed approval does not count")

	passed, _ = runReviewGate(t, author, []fakeReview{personReview("OWNER", "APPROVED", headSHA)})
	assert.False(t, passed, "on another author's pull request a person's approval does not pass the check")
}

// @scenario "On a pull request the Laze bot opened, the review check passes only on a maintainer's approval of the head commit"
func TestReviewGatePassesOnAMaintainersApprovalOfTheBotsPullRequest(t *testing.T) {
	for _, association := range []string{"OWNER", "MEMBER", "COLLABORATOR"} {
		passed, out := runReviewGate(t, ReviewBot, []fakeReview{botReview("COMMENTED", headSHA), personReview(association, "APPROVED", headSHA)})
		assert.True(t, passed, association+": "+out)
	}

	passed, out := runReviewGate(t, ReviewBot, []fakeReview{botReview("APPROVED", headSHA)})
	assert.False(t, passed, "the bot cannot pass the check on its own pull request")
	assert.Contains(t, out, "No review from a person with write access")

	passed, _ = runReviewGate(t, ReviewBot, []fakeReview{personReview("CONTRIBUTOR", "APPROVED", headSHA)})
	assert.False(t, passed, "a person without write access does not pass the check")

	passed, _ = runReviewGate(t, ReviewBot, []fakeReview{{Login: "other[bot]", Type: "Bot", Association: "MEMBER", State: "APPROVED", Commit: headSHA}})
	assert.False(t, passed, "another bot does not pass the check")

	passed, out = runReviewGate(t, ReviewBot, []fakeReview{personReview("MEMBER", "APPROVED", olderSHA)})
	assert.False(t, passed, "an approval of an older commit does not count")
	assert.Contains(t, out, "a new push needs a new approval")

	passed, _ = runReviewGate(t, ReviewBot, []fakeReview{personReview("MEMBER", "APPROVED", headSHA), personReview("COLLABORATOR", "CHANGES_REQUESTED", headSHA)})
	assert.False(t, passed, "a later request for changes wins")
}
