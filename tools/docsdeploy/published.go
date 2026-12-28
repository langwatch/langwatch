package docsdeploy

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"regexp"
)

// Published finds the commit the docs site was last published from, in
// docs-site.yml's own runs on main, so the change gate diffs a push from it and
// a docs merge whose run was cancelled or failed ships with the next run. Any
// doubt answers no base, and the push runs in full. Spec: specs/ci/docs-deploy.feature
type Published struct {
	// API is the Actions API root and Repo is owner/name, as the runner's
	// GITHUB_API_URL and GITHUB_REPOSITORY give them.
	API, Repo, Token string
	Client           *http.Client
	// Fetch makes the commit available to the checkout's diff.
	Fetch func(ctx context.Context, sha string) error
}

// Base is what the gate diffs a push from.
type Base struct {
	// SHA is the published commit; empty means run in full.
	SHA string
	// Behind is set when the push is older than the last deploy that ran, even
	// a failed one: a re-run of an older run, which must leave the newer site alone.
	Behind bool
}

// Lookback is how many completed runs are read for a deploy that ran.
const Lookback = 30

var fullSHA = regexp.MustCompile(`^[0-9a-f]{40}$`)

// deploy is the newest deploy job that ran: its run's commit and how it ended.
type deploy struct {
	SHA, Conclusion string
}

// Find returns the base for a push of head, and why it has none.
func (p Published) Find(ctx context.Context, head string) (Base, string) {
	last, why := p.lastDeployed(ctx)
	if last.SHA == "" {
		return Base{}, why
	}
	var compare struct {
		Status string `json:"status"`
	}
	if err := p.get(ctx, fmt.Sprintf("compare/%s...%s", last.SHA, head), &compare); err != nil {
		return Base{}, fmt.Sprintf("could not compare %s with this push: %v", last.SHA, err)
	}
	switch {
	case compare.Status == "behind":
		return Base{Behind: true}, ""
	case compare.Status != "ahead" && compare.Status != "identical":
		return Base{}, fmt.Sprintf("this push is %q from %s", compare.Status, last.SHA)
	case last.Conclusion != "success":
		return Base{}, fmt.Sprintf("the last deploy, of %s, ended %s and may have left the site part-way", last.SHA, last.Conclusion)
	}
	if err := p.Fetch(ctx, last.SHA); err != nil {
		return Base{}, fmt.Sprintf("could not fetch %s: %v", last.SHA, err)
	}

	return Base{SHA: last.SHA}, ""
}

// Output is what published-base writes to $GITHUB_OUTPUT for the base, and the
// warning it prints, if any, given why there is no base.
func (b Base) Output(why string) (output, warning string) { //nolint:nonamedreturns // two strings read better named
	switch {
	case b.Behind:
		return "behind=true\n", "::warning::Leaving the newer published site alone: this push is older than the last deploy.\n"
	case b.SHA != "":
		return "sha=" + b.SHA + "\n", ""
	default:
		return "", fmt.Sprintf("::warning::No published commit to diff from (%s); building everything.\n", why)
	}
}

// lastDeployed walks the completed runs on main, newest first, to the first
// whose deploy job ran, and returns its commit and conclusion.
func (p Published) lastDeployed(ctx context.Context) (deploy, string) {
	var runs struct {
		Runs []struct {
			ID      int64  `json:"id"`
			HeadSHA string `json:"head_sha"`
		} `json:"workflow_runs"`
	}
	path := fmt.Sprintf("actions/workflows/docs-site.yml/runs?branch=main&status=completed&per_page=%d", Lookback)
	if err := p.get(ctx, path, &runs); err != nil {
		return deploy{}, fmt.Sprintf("could not read the runs: %v", err)
	}
	for _, run := range runs.Runs {
		conclusion, err := p.deployConclusion(ctx, run.ID)
		if err != nil {
			return deploy{}, fmt.Sprintf("could not read run %d: %v", run.ID, err)
		}
		if conclusion == "" || conclusion == "skipped" {
			continue
		}
		if !fullSHA.MatchString(run.HeadSHA) {
			return deploy{}, fmt.Sprintf("run %d names no commit", run.ID)
		}

		return deploy{SHA: run.HeadSHA, Conclusion: conclusion}, ""
	}

	return deploy{}, fmt.Sprintf("no deploy ran in the last %d runs", Lookback)
}

// deployConclusion is the run's deploy job conclusion; "" when it has none.
func (p Published) deployConclusion(ctx context.Context, runID int64) (string, error) {
	var jobs struct {
		Jobs []struct {
			Name       string `json:"name"`
			Conclusion string `json:"conclusion"`
		} `json:"jobs"`
	}
	if err := p.get(ctx, fmt.Sprintf("actions/runs/%d/jobs?per_page=100", runID), &jobs); err != nil {
		return "", err
	}
	for _, job := range jobs.Jobs {
		if job.Name == "deploy" {
			return job.Conclusion, nil
		}
	}

	return "", nil
}

func (p Published) get(ctx context.Context, path string, into any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("%s/repos/%s/%s", p.API, p.Repo, path), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	if p.Token != "" {
		req.Header.Set("Authorization", "Bearer "+p.Token)
	}
	resp, err := p.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: %s", path, resp.Status)
	}

	return json.NewDecoder(resp.Body).Decode(into)
}

// GitFetch fetches one commit into the checkout in dir, objects only.
func GitFetch(dir string) func(ctx context.Context, sha string) error {
	return func(ctx context.Context, sha string) error {
		cmd := exec.CommandContext(ctx, "git", "fetch", "-q", "--depth=1", "--no-tags", "origin", sha)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("%w: %s", err, out)
		}

		return nil
	}
}
