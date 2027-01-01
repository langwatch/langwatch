package docsdeploy_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/ciscan"
	"github.com/langwatch/langwatch/tools/docsdeploy"
)

// changesJob is docs-site.yml's change gate, up to the job after it.
func changesJob(t *testing.T) string {
	t.Helper()
	wf := readRepoFile(t, ".github/workflows/docs-site.yml")
	start := strings.Index(wf, "\n  changes:\n")
	end := strings.Index(wf, "\n  verify:\n")
	if start < 0 || end < start {
		t.Fatal("docs-site.yml has no changes job before verify")
	}

	return wf[start:end]
}

const publishedStepName = "Find the commit the site was last published from"

// publishedStep reads the gate's published-commit step from the workflow.
func publishedStep(t *testing.T) ciscan.Step {
	t.Helper()
	root, err := ciscan.RepoRoot(".")
	if err != nil {
		t.Fatal(err)
	}
	workflow, err := ciscan.Load(root, ".github/workflows/docs-site.yml")
	if err != nil {
		t.Fatal(err)
	}
	steps := workflow.Jobs["changes"].Steps
	for i := range steps {
		if steps[i].Name == publishedStepName {
			return steps[i]
		}
	}
	t.Fatalf("the changes job has no %q step", publishedStepName)

	return ciscan.Step{}
}

// run is one completed docs-site run on main as the Actions API lists it, newest first.
type run struct {
	commit string // a key into the replay's commits
	deploy string // the deploy job's conclusion; "" when the run has no jobs
}

type replay struct {
	name    string
	commits [][2]string // commit name and the file it touches, oldest first; the last is this push
	history []run       // completed runs, newest first
	unknown bool        // the newest successful deploy names a commit origin does not have
	at      string      // the commit this run is for, when it re-runs an older one; else the last
	apiDown bool        // the Actions API answers 500
	// what the fixed gate decides, and what diffing only this push decided
	wantBase  string
	wantBuild bool
	oldBuild  bool
}

func g(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main"}, args...)...) //nolint:gosec // git with the test's own arguments
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}

	return strings.TrimSpace(string(out))
}

// commitAll builds origin from the replay's commits and returns each commit's sha by name.
func commitAll(t *testing.T, origin string, commits [][2]string) map[string]string {
	t.Helper()
	if err := os.MkdirAll(origin, 0o750); err != nil {
		t.Fatal(err)
	}
	g(t, origin, "init", "-q")
	g(t, origin, "config", "uploadpack.allowAnySHA1InWant", "true")
	shas := map[string]string{}
	for _, c := range commits {
		name, file := c[0], c[1]
		path := filepath.Join(origin, file)
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(name+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		g(t, origin, "add", "-A")
		g(t, origin, "commit", "-q", "-m", name)
		shas[name] = g(t, origin, "rev-parse", "HEAD")
	}

	return shas
}

// fakeActions answers the two Actions API reads the step makes.
func fakeActions(t *testing.T, origin string, history []run, shas map[string]string, down bool) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	if down {
		mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusInternalServerError) })
		server := httptest.NewServer(mux)
		t.Cleanup(server.Close)

		return server
	}
	type wfRun struct {
		ID      int    `json:"id"`
		HeadSHA string `json:"head_sha"`
	}
	var runs []wfRun
	for i, r := range history {
		runs = append(runs, wfRun{ID: i + 1, HeadSHA: shas[r.commit]})
	}
	mux.HandleFunc("/repos/acme/docs/actions/workflows/docs-site.yml/runs", func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Query().Get("branch") != "main" || req.URL.Query().Get("status") != "completed" {
			t.Errorf("the runs read must ask for completed runs on main: %s", req.URL.RawQuery)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"workflow_runs": runs})
	})
	mux.HandleFunc("/repos/acme/docs/compare/", func(w http.ResponseWriter, req *http.Request) {
		base, head, _ := strings.Cut(strings.TrimPrefix(req.URL.Path, "/repos/acme/docs/compare/"), "...")
		status := order(origin, base, head)
		if status == "" {
			http.NotFound(w, req)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"status": status})
	})
	for i, r := range history {
		jobs := []map[string]string{}
		if r.deploy != "" {
			jobs = append(jobs, map[string]string{"name": "changes", "conclusion": "success"}, map[string]string{"name": "deploy", "conclusion": r.deploy})
		}
		mux.HandleFunc(fmt.Sprintf("/repos/acme/docs/actions/runs/%d/jobs", i+1), func(w http.ResponseWriter, _ *http.Request) {
			_ = json.NewEncoder(w).Encode(map[string]any{"jobs": jobs})
		})
	}
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)

	return server
}

// order is the compare API's status of head against base.
func order(origin, base, head string) string {
	ancestor := func(a, b string) bool {
		return exec.Command("git", "-C", origin, "merge-base", "--is-ancestor", a, b).Run() == nil //nolint:gosec // shas from the fake API's own request path, in a temp repository
	}
	switch {
	case base == head:
		return "identical"
	case ancestor(base, head):
		return "ahead"
	case ancestor(head, base):
		return "behind"
	default:
		return ""
	}
}

// showsSite is the docs-site filter applied to `git diff base..HEAD`, as dorny/paths-filter does with a base.
func showsSite(t *testing.T, dir, base string) bool {
	t.Helper()
	changed := g(t, dir, "diff", "--name-only", base+"..HEAD")
	for _, path := range strings.Split(changed, "\n") {
		for _, pattern := range siteFilter(t, "docs-site") {
			dirPattern, isDir := strings.CutSuffix(pattern, "/**")
			if path == pattern || (isDir && strings.HasPrefix(path, dirPattern+"/")) {
				return true
			}
		}
	}

	return false
}

// decide reads published-base's output as docs-site.yml does: behind=true skips,
// sha= diffs from that commit, nothing runs in full.
func decide(t *testing.T, runner string, output string) (base string, build bool) { //nolint:nonamedreturns // two results read better named
	t.Helper()
	switch {
	case output == "behind=true\n":
		return "", false
	case strings.HasPrefix(output, "sha="):
		base = strings.TrimSuffix(strings.TrimPrefix(output, "sha="), "\n")

		return base, showsSite(t, runner, base)
	case output == "":
		return "", true
	default:
		t.Fatalf("published-base printed %q, which docs-site.yml does not read", output)

		return "", false
	}
}

// gate runs the gate's lookup for this push in a runner checkout and returns the
// base it chose ("" = run in full), what the gate then decides, and what diffing
// only this push decided.
func gate(t *testing.T, c replay) (base string, build bool, shas map[string]string, oldBuild bool) { //nolint:nonamedreturns // four results read better named
	t.Helper()
	work := t.TempDir()
	origin := filepath.Join(work, "origin")
	shas = commitAll(t, origin, c.commits)
	if c.unknown {
		shas["gone"] = strings.Repeat("ab", 20)
	}
	server := fakeActions(t, origin, c.history, shas, c.apiDown)
	runner := filepath.Join(work, "runner")
	g(t, work, "clone", "-q", "file://"+origin, runner)
	if c.at != "" {
		g(t, runner, "checkout", "-q", shas[c.at])
	}
	published := docsdeploy.Published{
		API: server.URL, Repo: "acme/docs", Token: "test-token",
		Client: server.Client(), Fetch: docsdeploy.GitFetch(runner),
	}
	found, why := published.Find(context.Background(), g(t, runner, "rev-parse", "HEAD"))
	output, _ := found.Output(why)
	base, build = decide(t, runner, output)

	return base, build, shas, showsSite(t, runner, "HEAD^")
}

var replays = []replay{
	{
		name:      "two docs merges land together and the merge after them shows nothing",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"A", "docs/a.mdx"}, {"B", "docs/b.mdx"}, {"C", "charts/c.yaml"}},
		history:   []run{{commit: "B"}, {commit: "A"}, {commit: "P", deploy: "success"}},
		wantBase:  "P",
		wantBuild: true,
		oldBuild:  false,
	},
	{
		name:      "a docs merge whose build failed, then a merge that shows nothing",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"A", "docs/a.mdx"}, {"B", "charts/b.yaml"}},
		history:   []run{{commit: "A", deploy: "skipped"}, {commit: "P", deploy: "success"}},
		wantBase:  "P",
		wantBuild: true,
		oldBuild:  false,
	},
	{
		name:      "a deploy that stopped part-way runs everything on the next push",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"B", "docs/b.mdx"}, {"C", "charts/c.yaml"}},
		history:   []run{{commit: "B", deploy: "failure"}, {commit: "P", deploy: "success"}},
		wantBase:  "",
		wantBuild: true,
		oldBuild:  false,
	},
	{
		name:      "a cancelled deploy runs everything on the next push",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"B", "docs/b.mdx"}, {"C", "charts/c.yaml"}},
		history:   []run{{commit: "B", deploy: "cancelled"}, {commit: "P", deploy: "success"}},
		wantBase:  "",
		wantBuild: true,
		oldBuild:  false,
	},
	{
		name:      "nothing the site shows changed since the last publish",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"Q", "charts/q.yaml"}, {"R", "charts/r.yaml"}},
		history:   []run{{commit: "Q", deploy: "skipped"}, {commit: "P", deploy: "success"}},
		wantBase:  "P",
		wantBuild: false,
		oldBuild:  false,
	},
	{
		name:      "no deploy in the history runs everything",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"Q", "charts/q.yaml"}},
		history:   []run{{commit: "P", deploy: "skipped"}},
		wantBase:  "",
		wantBuild: true,
		oldBuild:  false,
	},
	{
		name:      "a re-run of an older run leaves the newer published commit alone",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"X0", "packages/observability/x.ts"}, {"X1", "docs/x.mdx"}},
		history:   []run{{commit: "X1", deploy: "success"}, {commit: "X0", deploy: "skipped"}},
		at:        "X0",
		wantBase:  "",
		wantBuild: false,
		oldBuild:  false,
	},
	{
		name:      "a re-run of the newest run after the deploy before it failed runs everything",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"X0", "docs/x0.mdx"}, {"X1", "docs/x1.mdx"}},
		history:   []run{{commit: "X1", deploy: "skipped"}, {commit: "X0", deploy: "failure"}, {commit: "P", deploy: "success"}},
		wantBase:  "",
		wantBuild: true,
		oldBuild:  true,
	},
	{
		name:      "a re-run of the run whose deploy failed runs everything",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"X0", "docs/x0.mdx"}},
		history:   []run{{commit: "X0", deploy: "failure"}, {commit: "P", deploy: "success"}},
		wantBase:  "",
		wantBuild: true,
		oldBuild:  true,
	},
	{
		name:      "a re-run of an older run after a newer deploy failed leaves the site alone",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"X0", "docs/x0.mdx"}, {"X1", "docs/x1.mdx"}},
		history:   []run{{commit: "X1", deploy: "failure"}, {commit: "X0", deploy: "success"}},
		at:        "X0",
		wantBase:  "",
		wantBuild: false,
		oldBuild:  true,
	},
	{
		name:      "a re-run with no deploy in the history runs everything",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"X0", "docs/x0.mdx"}},
		history:   []run{{commit: "X0", deploy: "skipped"}, {commit: "P", deploy: "skipped"}},
		wantBase:  "",
		wantBuild: true,
		oldBuild:  true,
	},
	{
		name:      "an Actions API that cannot be read runs everything",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"Q", "charts/q.yaml"}},
		history:   []run{{commit: "P", deploy: "success"}},
		apiDown:   true,
		wantBase:  "",
		wantBuild: true,
		oldBuild:  false,
	},
	{
		name:      "a re-run of an older run while the Actions API cannot be read runs everything",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"X0", "docs/x0.mdx"}, {"X1", "docs/x1.mdx"}},
		history:   []run{{commit: "X1", deploy: "success"}},
		at:        "X0",
		apiDown:   true,
		wantBase:  "",
		wantBuild: true,
		oldBuild:  true,
	},
	{
		name:      "a published commit the checkout cannot fetch runs everything",
		commits:   [][2]string{{"P", "docs/p.mdx"}, {"Q", "charts/q.yaml"}},
		history:   []run{{commit: "gone", deploy: "success"}},
		unknown:   true,
		wantBase:  "",
		wantBuild: true,
		oldBuild:  false,
	},
}

// @scenario "A docs merge whose run was cancelled or failed is published by the next run"
func TestTheGateDiffsFromTheLastPublishedCommit(t *testing.T) {
	for _, c := range replays {
		t.Run(c.name, func(t *testing.T) {
			base, build, shas, oldBuild := gate(t, c)
			if want := shas[c.wantBase]; base != want {
				t.Errorf("base = %q, want %q (commit %s)", base, want, c.wantBase)
			}
			if build != c.wantBuild {
				t.Errorf("builds and deploys = %v, want %v", build, c.wantBuild)
			}
			if oldBuild != c.oldBuild {
				t.Errorf("diffing only this push decided %v, want %v: the replay no longer shows the old loss", oldBuild, c.oldBuild)
			}
		})
	}
}

// @scenario "A docs merge whose run was cancelled or failed is published by the next run"
func TestTheGateHandsThePublishedCommitToTheDetector(t *testing.T) {
	job := changesJob(t)
	for _, want := range []string{
		"\n      actions: read",
		"        if: github.event_name == 'push'\n        id: published\n",
		"          push-strategy: ${{ steps.published.outputs.sha != '' && 'diff' || 'force' }}\n",
		"          push-base: ${{ steps.published.outputs.sha }}\n",
		// verify diffs each push on its own, so a change it covers is not checked again on every later push
		"        id: detect\n        with:\n          push-strategy: diff\n          filters: |\n            relevant:\n",
	} {
		if !strings.Contains(job, want) {
			t.Errorf("the changes job lacks %q", want)
		}
	}
	if strings.Index(job, "- name: "+publishedStepName) > strings.Index(job, "uses: ./.github/actions/detect-changes") {
		t.Error("the published commit must be read before the detector runs")
	}
	step := publishedStep(t)
	if step.If != "github.event_name == 'push'" || !strings.Contains(step.Run, "go run ./cmd/docsdeploy published-base -head \"$GITHUB_SHA\" >> \"$GITHUB_OUTPUT\"") {
		t.Errorf("the step must run docsdeploy published-base on a push into the step outputs: if %q, run %q", step.If, step.Run)
	}
	detector := readRepoFile(t, ".github/actions/detect-changes/action.yml")
	for _, want := range []string{"\n  push-base:\n", "        base: ${{ inputs.push-base }}\n"} {
		if !strings.Contains(detector, want) {
			t.Errorf("the change detector lacks %q", want)
		}
	}
}

// @scenario "A docs merge whose run was cancelled or failed is published by the next run"
func TestPublishedBasePrintsWhatTheWorkflowReads(t *testing.T) {
	sha := strings.Repeat("ab", 20)
	for _, c := range []struct {
		name             string
		base             docsdeploy.Base
		output, warnHint string
	}{
		{"a published commit", docsdeploy.Base{SHA: sha}, "sha=" + sha + "\n", ""},
		{"an older push", docsdeploy.Base{Behind: true}, "behind=true\n", "Leaving the newer published site alone"},
		{"no base", docsdeploy.Base{}, "", "No published commit to diff from (the API is down); building everything."},
	} {
		t.Run(c.name, func(t *testing.T) {
			output, warning := c.base.Output("the API is down")
			if output != c.output {
				t.Errorf("output = %q, want %q", output, c.output)
			}
			if !strings.Contains(warning, c.warnHint) || (c.warnHint == "") != (warning == "") {
				t.Errorf("warning = %q, want one containing %q", warning, c.warnHint)
			}
		})
	}
}
