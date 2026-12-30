package docsdeploy_test

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

func docsSiteJobs(t *testing.T) map[string]ciscan.Job {
	t.Helper()
	workflow, err := ciscan.Load(repoRoot, ".github/workflows/docs-site.yml")
	if err != nil {
		t.Fatal(err)
	}

	return workflow.Jobs
}

// gateRun is one evaluation of a job's `if:`: the expression contexts, the results of
// its needs and whether the run itself was cancelled.
type gateRun struct {
	context   map[string]string
	results   map[string]string
	cancelled bool
}

var statusCall = regexp.MustCompile(`\b(success|failure|cancelled|always)\(\)`)

// jobRuns evaluates a job-level `if:` as GitHub does: with no status function in it,
// GitHub adds success(), which is false as soon as one need was skipped, failed or cancelled.
func jobRuns(t *testing.T, cond string, r gateRun) bool {
	t.Helper()
	cond = strings.TrimSpace(cond)
	if cond == "" {
		cond = "success()"
	} else if !statusCall.MatchString(cond) {
		cond = "success() && (" + cond + ")"
	}
	p := &exprParser{t: t, src: cond, run: r}
	v := p.or()
	p.skipSpace()
	if p.pos != len(p.src) {
		t.Fatalf("unparsed rest of %q: %q", cond, p.src[p.pos:])
	}

	return truthy(v)
}

// exprParser reads the subset of GitHub's expression language docs-site.yml's job gates use.
type exprParser struct {
	t   *testing.T
	src string
	pos int
	run gateRun
}

func truthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	}

	return true
}

func (p *exprParser) skipSpace() {
	for p.pos < len(p.src) && strings.ContainsRune(" \t\n", rune(p.src[p.pos])) {
		p.pos++
	}
}

func (p *exprParser) eat(token string) bool {
	p.skipSpace()
	if strings.HasPrefix(p.src[p.pos:], token) {
		p.pos += len(token)

		return true
	}

	return false
}

func (p *exprParser) or() any {
	v := p.and()
	for p.eat("||") {
		r := p.and()
		if !truthy(v) {
			v = r
		}
	}

	return v
}

func (p *exprParser) and() any {
	v := p.compare()
	for p.eat("&&") {
		r := p.compare()
		if truthy(v) {
			v = r
		}
	}

	return v
}

// unary binds ! tighter than a comparison, as GitHub does.
func (p *exprParser) unary() any {
	if p.eat("!") {
		return !truthy(p.unary())
	}

	return p.primary()
}

// compare reads null as the empty string, since GitHub coerces both to 0 when it compares them.
func (p *exprParser) compare() any {
	left := p.unary()
	for _, op := range []string{"==", "!="} {
		if p.eat(op) {
			right := p.unary()
			equal := strings.EqualFold(text(left), text(right))

			return equal == (op == "==")
		}
	}

	return left
}

func text(v any) string {
	if v == nil {
		return ""
	}

	return fmt.Sprint(v)
}

var identifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]*`)

func (p *exprParser) primary() any {
	p.skipSpace()
	if p.eat("(") {
		v := p.or()
		if !p.eat(")") {
			p.t.Fatalf("missing ) in %q", p.src)
		}

		return v
	}
	if p.eat("'") {
		end := strings.IndexByte(p.src[p.pos:], '\'')
		if end < 0 {
			p.t.Fatalf("unterminated string in %q", p.src)
		}
		s := p.src[p.pos : p.pos+end]
		p.pos += end + 1

		return s
	}
	name := identifier.FindString(p.src[p.pos:])
	if name == "" {
		p.t.Fatalf("unexpected %q in %q", p.src[p.pos:], p.src)
	}
	p.pos += len(name)
	if p.eat("(") {
		if !p.eat(")") {
			p.t.Fatalf("%s() with arguments is outside this evaluator: %q", name, p.src)
		}

		return p.status(name)
	}
	switch name {
	case "true":
		return true
	case "false":
		return false
	case "null":
		return nil
	}
	if need, ok := strings.CutPrefix(name, "needs."); ok && strings.HasSuffix(need, ".result") {
		return p.run.results[strings.TrimSuffix(need, ".result")]
	}
	if v, ok := p.run.context[name]; ok {
		return v
	}
	if strings.HasPrefix(name, "vars.") {
		return ""
	}
	p.t.Fatalf("the test gives no value for %s in %q", name, p.src)

	return nil
}

// status is a status function at job level, over the job's needs.
func (p *exprParser) status(name string) bool {
	someNeed := func(result string) bool {
		for _, r := range p.run.results {
			if r == result {
				return true
			}
		}

		return false
	}
	switch name {
	case "always":
		return true
	case "cancelled":
		return p.run.cancelled
	case "failure":
		return someNeed("failure")
	case "success":
		if p.run.cancelled {
			return false
		}
		for _, r := range p.run.results {
			if r != "success" {
				return false
			}
		}

		return true
	}
	p.t.Fatalf("unknown function %s()", name)

	return false
}

var jobResults = []string{"success", "skipped", "failure", "cancelled"}

// @scenario "Only main deploys, and only after the docs checks pass"
func TestDeployGateOverEveryResultOfItsNeeds(t *testing.T) {
	deploy := docsSiteJobs(t)["deploy"]
	for _, ref := range []string{"refs/heads/main", "refs/heads/feature"} {
		for _, results := range everyResult("verify", "build", "links", "check") {
			r := gateRun{
				context: map[string]string{
					"github.ref":                      ref,
					"github.event_name":               "push",
					"needs.changes.outputs.docs-site": "true",
					"vars.DOCS_SITE_BUCKET":           "docs-bucket",
				},
				results:   results,
				cancelled: slices.Contains(slices.Collect(maps.Values(results)), "cancelled"),
			}
			want := ref == "refs/heads/main" && results["build"] == "success" && results["links"] == "success" &&
				results["check"] == "success" && (results["verify"] == "success" || results["verify"] == "skipped")
			if got := jobRuns(t, deploy.If, r); got != want {
				t.Errorf("on %s with needs %v, deploy runs = %t; want %t", ref, results, got, want)
			}
		}
	}
}

// everyResult is every combination of results the named jobs can end with, after a passed changes job.
func everyResult(jobs ...string) []map[string]string {
	combinations := []map[string]string{{"changes": "success"}}
	for _, job := range jobs {
		var next []map[string]string
		for _, before := range combinations {
			for _, result := range jobResults {
				after := maps.Clone(before)
				after[job] = result
				next = append(next, after)
			}
		}
		combinations = next
	}

	return combinations
}

// @scenario "A pull request runs the docs browser checks only when it changes the site's code"
func TestContentOnlyPullRequestsSkipTheBrowserChecks(t *testing.T) {
	jobs := docsSiteJobs(t)
	const always = "${{ github.event_name != 'pull_request' || steps.detect.outputs.site-code }}"
	if got := jobs["changes"].Outputs["site-code"]; got != always {
		t.Errorf("site-code = %s; main must always read true", got)
	}
	passed := map[string]string{"changes": "success", "build": "success"}
	for _, siteCode := range []string{"true", "false"} {
		r := gateRun{context: map[string]string{"needs.changes.outputs.site-code": siteCode}, results: passed}
		if got := jobRuns(t, jobs["check"].If, r); got != (siteCode == "true") {
			t.Errorf("with site-code %s the browser checks run = %t", siteCode, got)
		}
		if !jobRuns(t, jobs["links"].If, r) {
			t.Errorf("with site-code %s the link check is skipped", siteCode)
		}
	}
	for _, step := range jobs["verify"].Steps {
		isGated := step.If == "needs.changes.outputs.site-code == 'true'"
		readsPages := strings.HasSuffix(step.Run, "@langwatch/docs-site test")
		if step.Run != "" && isGated == readsPages {
			t.Errorf("verify step %q waits for site code = %t", step.Name, isGated)
		}
	}
}

// @scenario "A pull request runs the docs browser checks only when it changes the site's code"
func TestSiteCodeIsEveryRelevantPathButThePages(t *testing.T) {
	pages := map[string]bool{"docs/**": true, "CHANGELOG.md": true}
	code := map[string]bool{}
	for _, path := range siteFilter(t, "site-code") {
		code[path] = true
	}
	for _, path := range siteFilter(t, "relevant") {
		if code[path] == pages[path] {
			t.Errorf("%s is site code = %t", path, code[path])
		}
	}
}

// @scenario "Lighthouse runs on main and never on a pull request"
func TestLighthouseStaysOffPullRequests(t *testing.T) {
	jobs := docsSiteJobs(t)
	passed := map[string]string{"build": "success"}
	for event, want := range map[string]bool{"pull_request": false, "merge_group": false, "push": true, "workflow_dispatch": true} {
		r := gateRun{context: map[string]string{"github.event_name": event}, results: passed}
		if got := jobRuns(t, jobs["audit"].If, r); got != want {
			t.Errorf("on %s the audit runs = %t; want %t", event, got, want)
		}
	}
	if strings.Contains(deployJob(t), "audit") {
		t.Error("the deploy waits for the audit")
	}
	weekly := readRepoFile(t, ".github/workflows/docs-site-lighthouse-all.yml")
	if !strings.Contains(weekly, "cron: \"17 5 * * 1\"") {
		t.Error("the all-pages audit does not run every Monday")
	}
}

// @scenario "Only main deploys, and only after the docs checks pass"
func TestDeployGateWaitsForADocsChangeAndTheBucket(t *testing.T) {
	deploy := docsSiteJobs(t)["deploy"]
	passed := map[string]string{"changes": "success", "verify": "success", "build": "success", "links": "success", "check": "success"}
	for _, tc := range []struct {
		name, docsSite, bucket, event string
		cancelled, want               bool
	}{
		{"a push with docs changes waiting", "true", "docs-bucket", "push", false, true},
		{"a dispatch", "true", "docs-bucket", "workflow_dispatch", false, true},
		{"nothing the site shows changed", "false", "docs-bucket", "push", false, false},
		{"the bucket variable is unset", "true", "", "push", false, false},
		{"a merge queue run", "true", "docs-bucket", "merge_group", false, false},
		{"a run cancelled after every need passed", "true", "docs-bucket", "push", true, false},
	} {
		r := gateRun{
			context: map[string]string{
				"github.ref":                      "refs/heads/main",
				"github.event_name":               tc.event,
				"needs.changes.outputs.docs-site": tc.docsSite,
				"vars.DOCS_SITE_BUCKET":           tc.bucket,
			},
			results:   passed,
			cancelled: tc.cancelled,
		}
		if got := jobRuns(t, deploy.If, r); got != tc.want {
			t.Errorf("%s: deploy runs = %t; want %t", tc.name, got, tc.want)
		}
	}
}

// @scenario "A docs merge whose run was cancelled or failed is published by the next run"
func TestVerifyRunsWheneverTheSiteBuilds(t *testing.T) {
	jobs := docsSiteJobs(t)
	for _, relevant := range []string{"true", "false"} {
		for _, docsSite := range []string{"true", "false"} {
			r := gateRun{
				context: map[string]string{
					"needs.changes.outputs.relevant":  relevant,
					"needs.changes.outputs.docs-site": docsSite,
				},
				results: map[string]string{"changes": "success"},
			}
			verifies := jobRuns(t, jobs["verify"].If, r)
			builds := jobRuns(t, jobs["build"].If, r)
			t.Logf("verify-gate relevant=%s docs-site=%s verify=%t build=%t", relevant, docsSite, verifies, builds)
			if builds && !verifies {
				t.Errorf("with relevant %s and docs-site %s the site builds to deploy but verify is skipped", relevant, docsSite)
			}
			if relevant == "true" && !verifies {
				t.Errorf("a push whose own diff is relevant skips verify")
			}
		}
	}
}
