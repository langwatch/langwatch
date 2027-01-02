// Package slacknotify posts a CI job's failure on main to Slack, once: a job
// that was already red in the previous finished run on main posts nothing.
// Spec: specs/ci/package-suite-integration-lane.feature.
package slacknotify

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Run is the failing run and job.
type Run struct {
	Repository string // owner/name
	Workflow   string // workflow file name, e.g. langwatch-app-ci.yml
	RunID      int64
	Job        string // the job's display name; a matrix job's name also covers its " (i/n)" legs
	Poster     string // the job running this notifier, when it is not Job itself
	SHA        string
	Subject    string // the commit's first line
	Author     string
}

// Notifier reads the previous run from GitHub and posts to Slack.
type Notifier struct {
	API     string // https://api.github.com
	Token   string
	Webhook string
	HTTP    *http.Client
	// ReadLimit is how long reading earlier runs may take, so the caller's time still covers the post.
	ReadLimit time.Duration
}

// Result says what Notify did and why.
type Result struct {
	Posted bool
	Reason string
}

// Notify posts unless the same job, or any leg of it, was red in the last finished main run that ran it.
// A failed lookup posts anyway: a duplicate alert beats a silent red main.
func (n Notifier) Notify(ctx context.Context, run Run) (Result, error) {
	if n.Webhook == "" {
		return Result{Reason: "no webhook set"}, nil
	}
	readCtx, cancel := context.WithTimeout(ctx, n.ReadLimit)
	repeat, why := n.wasRed(readCtx, run)
	cancel()
	if repeat {
		return Result{Reason: why}, nil
	}
	if err := n.post(ctx, run); err != nil {
		return Result{}, err
	}

	return Result{Posted: true, Reason: why}, nil
}

type runsPage struct {
	Runs []finishedRun `json:"workflow_runs"`
}

type finishedRun struct {
	ID         int64  `json:"id"`
	Conclusion string `json:"conclusion"`
}

type jobsPage struct {
	Jobs []struct {
		Name       string `json:"name"`
		Conclusion string `json:"conclusion"`
	} `json:"jobs"`
}

// The history read back: a job that is new or renamed is in no earlier run.
const (
	runsPerPage = 50
	maxPages    = 3
)

// wasRed reports whether run.Job failed or timed out in the newest earlier
// finished run on main whose result counts (see seen.counts).
func (n Notifier) wasRed(ctx context.Context, run Run) (bool, string) {
	for page := 1; page <= maxPages; page++ {
		runs, err := n.finishedRuns(ctx, run, page)
		if err != nil {
			return false, "could not read earlier runs, posting: " + err.Error()
		}
		for _, r := range runs {
			if r.ID == run.RunID {
				continue
			}
			job, err := n.readJob(ctx, run, r.ID)
			if err != nil {
				return false, "could not read run " + strconv.FormatInt(r.ID, 10) + ", posting: " + err.Error()
			}
			if job.counts(r.Conclusion) {
				return verdict(run.Job, job.conclusion, r.ID)
			}
		}
		if len(runs) < runsPerPage {
			break
		}
	}

	return false, "no recent finished run on main ran " + run.Job
}

// finishedRuns is one page of the workflow's finished runs on main, newest first.
func (n Notifier) finishedRuns(ctx context.Context, run Run, page int) ([]finishedRun, error) {
	var runs runsPage
	q := url.Values{
		"branch": {"main"}, "event": {"push"}, "status": {"completed"},
		"per_page": {strconv.Itoa(runsPerPage)}, "page": {strconv.Itoa(page)},
	}
	path := fmt.Sprintf("/repos/%s/actions/workflows/%s/runs?%s", run.Repository, url.PathEscape(run.Workflow), q.Encode())
	err := n.get(ctx, path, &runs)

	return runs.Runs, err
}

func verdict(job, conclusion string, id int64) (bool, string) {
	if isRed(conclusion) {
		return true, fmt.Sprintf("%s was already %s in run %d", job, conclusion, id)
	}

	return false, fmt.Sprintf("%s was not red in run %d", job, id)
}

func isRed(conclusion string) bool {
	return conclusion == "failure" || conclusion == "cancelled"
}

// seen is what one earlier run says about the job.
type seen struct {
	conclusion string // red when any leg is red, "" when the job is not in the run
	posted     bool   // the job that posts to Slack got to post
}

// counts reports whether the job's result in a run with this conclusion is one to compare with.
// GitHub ends a run as cancelled for a newer push and for a timeout alike, so there a red job
// counts only if it was posted.
func (s seen) counts(runConclusion string) bool {
	if s.conclusion == "" {
		return false
	}

	return runConclusion != "cancelled" || !isRed(s.conclusion) || s.posted
}

// readJob reads run.Job and the job that posts for it from an earlier run.
func (n Notifier) readJob(ctx context.Context, run Run, id int64) (seen, error) {
	var jobs jobsPage
	if err := n.get(ctx, fmt.Sprintf("/repos/%s/actions/runs/%d/jobs?filter=latest&per_page=100", run.Repository, id), &jobs); err != nil {
		return seen{}, err
	}
	var s seen
	for _, j := range jobs.Jobs {
		if IsLegOf(j.Name, run.Job) && !isRed(s.conclusion) {
			s.conclusion = j.Conclusion
		}
		if run.posted(j.Name, j.Conclusion) {
			s.posted = true
		}
	}

	return s, nil
}

// posted reports whether a job with this name and conclusion posted to Slack for run.Job: a job
// of its own by succeeding, run.Job itself in a step that runs when it fails.
func (r Run) posted(name, conclusion string) bool {
	if r.Poster == "" || r.Poster == r.Job {
		return IsLegOf(name, r.Job) && conclusion == "failure"
	}

	return IsLegOf(name, r.Poster) && conclusion == "success"
}

// IsLegOf reports whether a job named name is job itself or one leg of it,
// "package-suites (3/8)" for "package-suites".
func IsLegOf(name, job string) bool {
	return name == job || strings.HasPrefix(name, job+" (")
}

func (n Notifier) get(ctx context.Context, path string, into any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, n.API+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	if n.Token != "" {
		req.Header.Set("Authorization", "Bearer "+n.Token)
	}
	resp, err := n.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: %s", path, resp.Status)
	}

	return json.NewDecoder(resp.Body).Decode(into)
}

// mrkdwn escapes Slack's control characters, so a commit subject holding
// <!channel> reads as text rather than pinging the channel.
var mrkdwn = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

// message is the Slack payload: a header, the job, commit and author, and a button to the run.
func message(run Run) map[string]any {
	short := run.SHA
	if len(short) > 7 {
		short = short[:7]
	}
	runURL := fmt.Sprintf("https://github.com/%s/actions/runs/%d", run.Repository, run.RunID)
	text := fmt.Sprintf("*Job:* %s\n*Commit:* %#q - %s\n*Author:* %s", run.Job, short, mrkdwn.Replace(run.Subject), mrkdwn.Replace(run.Author))

	return map[string]any{"blocks": []any{
		map[string]any{"type": "header", "text": map[string]any{"type": "plain_text", "text": "🚨 CI Job Failed on main", "emoji": true}},
		map[string]any{"type": "section", "text": map[string]any{"type": "mrkdwn", "text": text}},
		map[string]any{"type": "actions", "elements": []any{map[string]any{
			"type": "button", "text": map[string]any{"type": "plain_text", "text": "View Run", "emoji": true}, "url": runURL,
		}}},
	}}
}

func (n Notifier) post(ctx context.Context, run Run) error {
	body, err := json.Marshal(message(run))
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.Webhook, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := n.HTTP.Do(req)
	if err != nil {
		// A *url.Error names the URL, and the webhook URL is the secret.
		var urlErr *url.Error
		if errors.As(err, &urlErr) {
			err = urlErr.Err
		}
		return fmt.Errorf("post to Slack: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("post to Slack: %s: %s", resp.Status, detail)
	}

	return nil
}
