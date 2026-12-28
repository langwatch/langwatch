package docsdeploy_test

import (
	"fmt"
	"regexp"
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
func TestDeployGateOverEveryResultOfVerifyBuildAndCheck(t *testing.T) {
	deploy := docsSiteJobs(t)["deploy"]
	for _, ref := range []string{"refs/heads/main", "refs/heads/feature"} {
		for _, verify := range jobResults {
			for _, build := range jobResults {
				for _, check := range jobResults {
					r := gateRun{
						context: map[string]string{
							"github.ref":                      ref,
							"github.event_name":               "push",
							"needs.changes.outputs.docs-site": "true",
							"vars.DOCS_SITE_BUCKET":           "docs-bucket",
						},
						results:   map[string]string{"changes": "success", "verify": verify, "build": build, "check": check},
						cancelled: verify == "cancelled" || build == "cancelled" || check == "cancelled",
					}
					want := ref == "refs/heads/main" && build == "success" && check == "success" &&
						(verify == "success" || verify == "skipped")
					got := jobRuns(t, deploy.If, r)
					t.Logf("deploy-gate ref=%s verify=%s build=%s check=%s deploy=%t", ref, verify, build, check, got)
					if got != want {
						t.Errorf("on %s with verify %s, build %s and check %s, deploy runs = %t; want %t",
							ref, verify, build, check, got, want)
					}
				}
			}
		}
	}
}

// @scenario "Only main deploys, and only after the docs checks pass"
func TestDeployGateWaitsForADocsChangeAndTheBucket(t *testing.T) {
	deploy := docsSiteJobs(t)["deploy"]
	passed := map[string]string{"changes": "success", "verify": "success", "build": "success", "check": "success"}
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
