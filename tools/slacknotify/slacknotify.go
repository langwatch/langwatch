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
}

// Result says what Notify did for which job, and why.
type Result struct {
	Job    string
	Posted bool
	Reason string
}

// Notify posts unless the same job, or any leg of it, was red in the last finished main run that ran it.
// A failed lookup posts anyway: a duplicate alert beats a silent red main.
func (n Notifier) Notify(ctx context.Context, run Run) (Result, error) {
	if n.Webhook == "" {
		return Result{Job: run.Job, Reason: "no webhook set"}, nil
	}
	repeat, why := n.wasRed(ctx, run)
	if repeat {
		return Result{Job: run.Job, Reason: why}, nil
	}

	return n.postNow(ctx, run, why)
}

// postNow posts on a 20s budget of its own, so a slow lookup cannot leave it none.
func (n Notifier) postNow(ctx context.Context, run Run, why string) (Result, error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
	defer cancel()
	if err := n.post(ctx, run); err != nil {
		return Result{Job: run.Job}, err
	}

	return Result{Job: run.Job, Posted: true, Reason: why}, nil
}

// Mode is what to post for: one Job, or each red leg the embedded Legs name.
type Mode struct {
	Job string
	Legs
}

// Check needs exactly one of Job and Prefix, and Fallback exactly when Prefix is set.
func (m Mode) Check() error {
	if (m.Job == "") == (m.Prefix == "") || (m.Prefix == "") != (m.Fallback == "") {
		return errors.New("either -job, or -job-prefix with -fallback-job, is required")
	}

	return nil
}

// Deadline bounds the lookups: a minute for one job, 5 for the red legs. Each post has 20s of its own on top.
func (m Mode) Deadline() time.Duration {
	if m.Prefix != "" {
		return 5 * time.Minute
	}

	return time.Minute
}

// NotifyMode checks m, then posts for run.Job or for each red leg of this run attempt.
func (n Notifier) NotifyMode(ctx context.Context, run Run, m Mode) ([]Result, error) {
	if err := m.Check(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, m.Deadline())
	defer cancel()
	if m.Prefix != "" {
		return n.NotifyRedLegs(ctx, run, m.Legs)
	}
	run.Job = m.Job
	result, err := n.Notify(ctx, run)
	if err != nil {
		return nil, err
	}

	return []Result{result}, nil
}

// Legs picks the jobs of one run attempt to report: every job named with
// Prefix that failed or was cancelled, else Fallback.
type Legs struct {
	Attempt  int64
	Prefix   string
	Fallback string
}

// NotifyRedLegs runs Notify once per red leg, as run.Job. A failed jobs lookup,
// or one that finds no red leg, reports Fallback: a red main never posts nothing.
// One post failing does not stop the others; the error names every failed one.
func (n Notifier) NotifyRedLegs(ctx context.Context, run Run, legs Legs) ([]Result, error) {
	names, lookup := n.redLegs(ctx, run, legs)
	if lookup != nil || len(names) == 0 {
		names = []string{legs.Fallback}
	}
	var results []Result
	var failed []error
	for _, name := range names {
		leg := run
		leg.Job = name
		result, err := n.notifyLeg(ctx, leg, lookup)
		if err != nil {
			failed = append(failed, fmt.Errorf("%s: %w", name, err))
			continue
		}
		results = append(results, result)
	}

	return results, errors.Join(failed...)
}

// notifyLeg posts one leg on a minute of its own, so a slow leg cannot starve the next.
// After a failed lookup the red leg is unknown, so the fallback skips the repeat check.
func (n Notifier) notifyLeg(ctx context.Context, leg Run, lookup error) (Result, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	if lookup == nil {
		return n.Notify(ctx, leg)
	}
	if n.Webhook == "" {
		return Result{Job: leg.Job, Reason: fmt.Sprintf("no webhook set; jobs lookup failed: %v", lookup)}, nil
	}
	result, err := n.postNow(ctx, leg, fmt.Sprintf("jobs lookup failed: %v", lookup))
	if err != nil {
		return result, fmt.Errorf("%w (jobs lookup failed: %w)", err, lookup)
	}

	return result, nil
}

// redLegs are the jobs of this run attempt named with legs.Prefix that failed or were cancelled.
func (n Notifier) redLegs(ctx context.Context, run Run, legs Legs) ([]string, error) {
	if legs.Attempt < 1 {
		return nil, errors.New("no run attempt")
	}
	var jobs jobsPage
	if err := n.get(ctx, fmt.Sprintf("/repos/%s/actions/runs/%d/attempts/%d/jobs?per_page=100", run.Repository, run.RunID, legs.Attempt), &jobs); err != nil {
		return nil, err
	}
	var names []string
	for _, j := range jobs.Jobs {
		if strings.HasPrefix(j.Name, legs.Prefix) && (j.Conclusion == "failure" || j.Conclusion == "cancelled") {
			names = append(names, j.Name)
		}
	}

	return names, nil
}

type runsPage struct {
	Runs []struct {
		ID int64 `json:"id"`
	} `json:"workflow_runs"`
}

type jobsPage struct {
	Jobs []struct {
		Name       string `json:"name"`
		Conclusion string `json:"conclusion"`
	} `json:"jobs"`
}

// wasRed reports whether run.Job failed or was cancelled (a timeout) in the
// newest earlier finished run on main that ran the job. A run cancelled before
// it started holds no such job, so it is passed over rather than read as green.
func (n Notifier) wasRed(ctx context.Context, run Run) (bool, string) {
	var runs runsPage
	q := url.Values{"branch": {"main"}, "event": {"push"}, "status": {"completed"}, "per_page": {"10"}}
	path := fmt.Sprintf("/repos/%s/actions/workflows/%s/runs?%s", run.Repository, url.PathEscape(run.Workflow), q.Encode())
	if err := n.get(ctx, path, &runs); err != nil {
		return false, "could not read earlier runs, posting: " + err.Error()
	}
	for _, r := range runs.Runs {
		if r.ID == run.RunID {
			continue
		}
		conclusion, ran, err := n.jobConclusion(ctx, run, r.ID)
		if err != nil {
			return false, "could not read run " + strconv.FormatInt(r.ID, 10) + ", posting: " + err.Error()
		}
		if ran {
			return verdict(run.Job, conclusion, r.ID)
		}
	}

	return false, "no earlier finished run on main ran " + run.Job
}

func verdict(job, conclusion string, id int64) (bool, string) {
	if conclusion == "failure" || conclusion == "cancelled" {
		return true, fmt.Sprintf("%s was already %s in run %d", job, conclusion, id)
	}

	return false, fmt.Sprintf("%s was not red in run %d", job, id)
}

// jobConclusion is run.Job's conclusion in the given run, and whether it ran there.
// A matrix job is red when any of its legs is.
func (n Notifier) jobConclusion(ctx context.Context, run Run, id int64) (string, bool, error) {
	var jobs jobsPage
	if err := n.get(ctx, fmt.Sprintf("/repos/%s/actions/runs/%d/jobs?filter=latest&per_page=100", run.Repository, id), &jobs); err != nil {
		return "", false, err
	}
	conclusion, ran := "", false
	for _, j := range jobs.Jobs {
		if !IsLegOf(j.Name, run.Job) {
			continue
		}
		if !ran || j.Conclusion == "failure" || j.Conclusion == "cancelled" {
			conclusion = j.Conclusion
		}
		ran = true
		if conclusion == "failure" || conclusion == "cancelled" {
			break
		}
	}

	return conclusion, ran, nil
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
