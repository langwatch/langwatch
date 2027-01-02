package slacknotify_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/tools/slacknotify"
)

const job = "package-suites"

var failing = slacknotify.Run{
	Repository: "langwatch/langwatch", Workflow: "langwatch-app-ci.yml", RunID: 1000, Job: job,
	Poster: job + "-notify", SHA: "abcdef1234567890", Subject: "fix: something", Author: "someone",
}

// earlier is a finished run on main: its own conclusion, the one of its third shard, "" when no
// shard ran, and the one of the Slack job.
type earlier struct {
	run, suites, slack string
}

var (
	passed   = earlier{run: "success", suites: "success", slack: "skipped"}
	failed   = earlier{run: "failure", suites: "failure", slack: "success"}
	timedOut = earlier{run: "cancelled", suites: "cancelled", slack: "success"}
	// stopped is a run that a newer push canceled while its suites ran.
	stopped = earlier{run: "cancelled", suites: "cancelled", slack: "skipped"}
	// stoppedAfterFailure had a red shard by then, and no time to post it.
	stoppedAfterFailure = earlier{run: "cancelled", suites: "failure", slack: "skipped"}
	// stoppedAfterPosting was canceled while another job still ran.
	stoppedAfterPosting = earlier{run: "cancelled", suites: "failure", slack: "success"}
	// neverStarted was canceled while it waited for its turn.
	neverStarted = earlier{run: "cancelled"}
)

// fake serves the runs and jobs endpoints, newest run first, and records Slack posts.
type fake struct {
	history []earlier
	broken  bool
	hangs   bool // GitHub never answers
	pages   int  // how many pages of runs were asked for
	raw     []string
}

// runs is one page of the history, the failing run itself in front.
func (f *fake) runs(t *testing.T, q url.Values) []map[string]any {
	t.Helper()
	assert.Equal(t, "main", q.Get("branch"))
	assert.Equal(t, "completed", q.Get("status"))
	f.pages++
	all := []map[string]any{{"id": failing.RunID, "conclusion": "failure"}}
	for i, past := range f.history {
		all = append(all, map[string]any{"id": i, "conclusion": past.run})
	}
	page, _ := strconv.Atoi(q.Get("page"))
	size, _ := strconv.Atoi(q.Get("per_page"))
	start := min((page-1)*size, len(all))

	return all[start:min(start+size, len(all))]
}

func (f *fake) jobs(path string) []map[string]any {
	id, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(path, "/repos/langwatch/langwatch/actions/runs/"), "/jobs"))
	if err != nil || f.history[id].suites == "" {
		return []map[string]any{}
	}

	return []map[string]any{
		{"name": "lint", "conclusion": "success"},
		{"name": job + " (1/8)", "conclusion": "success"},
		{"name": job + " (3/8)", "conclusion": f.history[id].suites},
		{"name": job + " (8/8)", "conclusion": "success"},
		{"name": job + "-notify", "conclusion": f.history[id].slack},
	}
}

func (f *fake) start(t *testing.T) slacknotify.Notifier {
	t.Helper()
	gh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if f.hangs {
			<-r.Context().Done()
			return
		}
		if f.broken {
			http.Error(w, "boom", http.StatusBadGateway)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/actions/workflows/langwatch-app-ci.yml/runs") {
			_ = json.NewEncoder(w).Encode(map[string]any{"workflow_runs": f.runs(t, r.URL.Query())})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"jobs": f.jobs(r.URL.Path)})
	}))
	t.Cleanup(gh.Close)
	slack := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if !json.Valid(raw) {
			t.Errorf("Slack got a body that is not JSON: %s", raw)
		}
		f.raw = append(f.raw, string(raw))
	}))
	t.Cleanup(slack.Close)

	return slacknotify.Notifier{API: gh.URL, Webhook: slack.URL, HTTP: http.DefaultClient, ReadLimit: 10 * time.Second}
}

// @scenario "A red package-suites run on main posts to Slack"
func TestANewRedRunPostsToSlack(t *testing.T) {
	for name, history := range map[string][]earlier{
		"the job passed in the run before": {passed, failed},
		"there is no earlier finished run": nil,
	} {
		t.Run(name, func(t *testing.T) {
			f := &fake{history: history}
			result, err := f.start(t).Notify(context.Background(), failing)

			require.NoError(t, err)
			assert.True(t, result.Posted, result.Reason)
			require.Len(t, f.raw, 1)
			assert.Contains(t, f.raw[0], job)
			assert.Contains(t, f.raw[0], "abcdef1")
			assert.Contains(t, f.raw[0], "/actions/runs/1000")
		})
	}
}

// @scenario "A repeat failure or timeout on main posts once"
func TestARepeatFailureOrTimeoutDoesNotPostAgain(t *testing.T) {
	for name, history := range map[string][]earlier{
		"the job failed in the run before":                  {failed},
		"the job timed out, which ends the run as canceled": {timedOut, passed},
		"a newer push canceled the run after it posted":     {stoppedAfterPosting, passed},
		"runs that never started sit in front":              {neverStarted, neverStarted, failed},
	} {
		t.Run(name, func(t *testing.T) {
			f := &fake{history: history}
			result, err := f.start(t).Notify(context.Background(), failing)

			require.NoError(t, err)
			assert.False(t, result.Posted, result.Reason)
			assert.Empty(t, f.raw)
		})
	}
}

// @scenario "A run that a newer merge cancelled does not count for Slack"
func TestARunANewerPushCanceledIsPassedOver(t *testing.T) {
	for name, tc := range map[string]struct {
		history []earlier
		posts   bool
	}{
		"before it a green run":              {[]earlier{stopped, passed}, true},
		"with a red shard it had not posted": {[]earlier{stoppedAfterFailure, passed}, true},
		"before it a red run":                {[]earlier{stopped, failed}, false},
		"more of them than one page holds":   {append(slices.Repeat([]earlier{stopped}, 60), failed), false},
	} {
		t.Run(name, func(t *testing.T) {
			f := &fake{history: tc.history}
			result, err := f.start(t).Notify(context.Background(), failing)

			require.NoError(t, err)
			assert.Equal(t, tc.posts, result.Posted, result.Reason)
		})
	}
}

// A job that posts from its own step has posted only when it failed: a newer push cuts it short
// before that step.
func TestAJobThatPostsItselfCountsInACanceledRunOnlyWhenItFailed(t *testing.T) {
	run := failing
	run.Poster = job
	for conclusion, posts := range map[string]bool{"failure": false, "cancelled": true} {
		t.Run(conclusion, func(t *testing.T) {
			f := &fake{history: []earlier{{run: "cancelled", suites: conclusion, slack: "skipped"}, passed}}
			result, err := f.start(t).Notify(context.Background(), run)

			require.NoError(t, err)
			assert.Equal(t, posts, result.Posted, result.Reason)
		})
	}
}

// @scenario "A red package-suites run on main posts to Slack"
func TestAnUnreadableHistoryStillPosts(t *testing.T) {
	f := &fake{broken: true}
	result, err := f.start(t).Notify(context.Background(), failing)

	require.NoError(t, err)
	assert.True(t, result.Posted)
	assert.Len(t, f.raw, 1)
}

// @scenario "A red package-suites run on main posts to Slack"
func TestAJobNoEarlierRunHoldsPostsAfterAFewPages(t *testing.T) {
	f := &fake{history: slices.Repeat([]earlier{neverStarted}, 500)}
	result, err := f.start(t).Notify(context.Background(), failing)

	require.NoError(t, err)
	assert.True(t, result.Posted, result.Reason)
	assert.Equal(t, 3, f.pages)
}

// @scenario "A red package-suites run on main posts to Slack"
func TestAReadThatTakesTooLongStillPosts(t *testing.T) {
	f := &fake{hangs: true}
	n := f.start(t)
	n.ReadLimit = 50 * time.Millisecond
	result, err := n.Notify(context.Background(), failing)

	require.NoError(t, err)
	assert.True(t, result.Posted, result.Reason)
	assert.Len(t, f.raw, 1)
}

func TestNoWebhookPostsNothing(t *testing.T) {
	f := &fake{history: []earlier{passed}}
	n := f.start(t)
	n.Webhook = ""

	result, err := n.Notify(context.Background(), failing)

	require.NoError(t, err)
	assert.False(t, result.Posted)
	assert.Empty(t, f.raw)
}

func TestAPostErrorNeverNamesTheWebhook(t *testing.T) {
	f := &fake{history: []earlier{passed}}
	n := f.start(t)
	n.Webhook = "http://127.0.0.1:1/secret-hook-path"

	_, err := n.Notify(context.Background(), failing)

	require.Error(t, err)
	assert.NotContains(t, err.Error(), "secret-hook-path")
}

func TestACommitSubjectCannotPingTheChannel(t *testing.T) {
	f := &fake{history: []earlier{passed}}
	run := failing
	run.Subject = "fix: <!channel> & co"

	_, err := f.start(t).Notify(context.Background(), run)

	require.NoError(t, err)
	require.Len(t, f.raw, 1)
	var body struct {
		Blocks []struct {
			Text struct{ Text string } `json:"text"`
		} `json:"blocks"`
	}
	require.NoError(t, json.Unmarshal([]byte(f.raw[0]), &body))
	var texts []string
	for _, b := range body.Blocks {
		texts = append(texts, b.Text.Text)
	}
	posted := strings.Join(texts, "\n")
	assert.NotContains(t, posted, "<!channel>")
	assert.Contains(t, posted, "&lt;!channel&gt; &amp; co")
}
