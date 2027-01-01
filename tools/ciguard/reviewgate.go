package ciguard

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// Spec: specs/ci/review-gate.feature

const (
	// ReviewEventFile starts the verdict on each submitted review.
	ReviewEventFile = ".github/workflows/review-gate.yml"
	// ReviewCheckFile posts the required "review" status from main.
	ReviewCheckFile = ".github/workflows/review-check.yml"
	// ReviewCheck is the check main's ruleset requires.
	ReviewCheck = "review"
	// ReviewBot is the Laze review bot whose approval of the head passes it.
	ReviewBot         = "laze-agents[bot]"
	reviewEventName   = "review gate"
	reviewHeadSHA     = "${{ github.event.workflow_run.head_sha }}"
	reviewEventOnly   = "pull_request_review"
	reviewVerdictOnly = "workflow_run"
	// reviewEventIf skips only comment reviews, which never change the verdict; a dismissal's state is "dismissed".
	reviewEventIf = "github.event.review.state != 'commented'"
	// reviewCheckIf skips only a comment review's run: a failed or cancelled trigger still gets its verdict.
	reviewCheckIf = "github.event.workflow_run.conclusion != 'skipped'"
	// reviewCheckGroup keeps skipped runs apart, because a new run cancels the pending one in its group.
	reviewCheckGroup = "review-check-${{ github.event.workflow_run.head_sha }}-${{ github.event.workflow_run.conclusion == 'skipped' }}"
)

// reviewCheckPermissions are all the verdict job may hold.
var reviewCheckPermissions = map[string]string{"checks": "write", "contents": "read", "pull-requests": "read", "statuses": "write"}

var (
	gitCheckout = regexp.MustCompile(`\b(git (checkout|clone|fetch|switch)|gh (pr|repo) (checkout|clone))\b`)
	// secretsAccess reads the secrets context (secrets.X, secrets['X'], toJSON(secrets)), not inputs.secrets.
	secretsAccess = regexp.MustCompile(`(?m)(?:^|[^\w.-])secrets\s*[.\[]|` + secretsInExpression)
	// secretsExpression is the part a run script is checked with: outside ${{ }} it is shell text.
	secretsExpression   = regexp.MustCompile(secretsInExpression)
	secretsInExpression = `\$\{\{(?:[^}]*[^}\w.-])?secrets\b`
	// echoOnly is a single echo of a plain string: a step with no side effect.
	echoOnly = regexp.MustCompile(`^echo "[^"$\\` + "`" + `]*"$`)
)

// reviewEventKeys are all a trigger's workflow, job and step may set.
var reviewEventKeys = map[string][]string{
	"workflow": {"jobs", "name", "on", "permissions"},
	"job":      {"if", "name", "permissions", "runs-on", "steps", "timeout-minutes"},
	"step":     {"name", "run"},
}

// reviewEventTypes are the review activities that change the verdict.
var reviewEventTypes = []string{"dismissed", "submitted"}

// verdictPins are what the verdict script must contain: strict errors, the
// head commit in its PR match and its post, and the bot.
var verdictPins = []string{"set -euo pipefail", `--arg sha "$HEAD_SHA"`, `"repos/$REPO/statuses/$HEAD_SHA"`, `-f context=review`, `"$BOT"`}

type reviewTriggers struct {
	Name string               `yaml:"name"`
	On   map[string]yaml.Node `yaml:"on"`
	Raw  []byte               `yaml:"-"`
}

type reviewTrigger struct {
	Types     []string `yaml:"types"`
	Workflows []string `yaml:"workflows"`
}

// ReviewGate checks the two review workflows: review-gate.yml only echoes on
// each submitted or dismissed review but a comment, and review-check.yml runs
// from main and posts the "review" status from the head's verdict. Neither has
// a "review" job. Other workflows, which could forge the check, are not scanned.
func ReviewGate(root string) ([]string, error) {
	event, eventOn, problems, err := loadReviewWorkflow(root, ReviewEventFile)
	if err != nil || event == nil {
		return problems, err
	}
	check, checkOn, checkProblems, err := loadReviewWorkflow(root, ReviewCheckFile)
	if err != nil || check == nil {
		return checkProblems, err
	}
	problems = append(problems, checkProblems...)
	problems = append(problems, reviewEventProblems(event, eventOn)...)
	problems = append(problems, reviewCheckProblems(check, checkOn)...)
	problems = append(problems, reviewNamedJobs(event)...)

	return append(problems, reviewNamedJobs(check)...), nil
}

// reviewNamedJobs names each job of a review workflow whose key or name is
// "review", which would post a check of that name from the wrong run, or whose
// name is an expression, which GitHub could evaluate to "review".
func reviewNamedJobs(workflow *ciscan.Workflow) []string {
	var problems []string
	for _, name := range workflow.JobNames() {
		display := workflow.Jobs[name].Name
		if strings.EqualFold(name, ReviewCheck) || strings.EqualFold(strings.TrimSpace(display), ReviewCheck) {
			problems = append(problems, fmt.Sprintf("%s: job %s posts a %q check; only %s's verdict step may post it", workflow.Path, name, ReviewCheck, ReviewCheckFile))
		}
		if strings.Contains(display, "${{") {
			problems = append(problems, fmt.Sprintf("%s: job %s's name is an expression; a review workflow's job names are plain text", workflow.Path, name))
		}
	}

	return problems
}

// loadReviewWorkflow reads a workflow, its raw triggers and its safety
// problems; a missing file is a problem, not an error.
func loadReviewWorkflow(root, rel string) (*ciscan.Workflow, reviewTriggers, []string, error) {
	raw, err := os.ReadFile(filepath.Join(root, rel))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, reviewTriggers{}, []string{rel + ": missing, so nothing posts the required review check"}, nil
	}
	if err != nil {
		return nil, reviewTriggers{}, nil, err
	}
	workflow, err := ciscan.Load(root, rel)
	if err != nil {
		return nil, reviewTriggers{}, nil, err
	}
	var doc yaml.Node
	var triggers reviewTriggers
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		return nil, reviewTriggers{}, nil, fmt.Errorf("parse %s: %w", rel, err)
	}
	if err := doc.Decode(&triggers); err != nil {
		return nil, reviewTriggers{}, nil, fmt.Errorf("parse %s: %w", rel, err)
	}
	problems := reviewSafetyProblems(workflow)
	if readsSecret(&doc, stepScripts(&doc)) {
		problems = append(problems, rel+": reads a secret; the review workflows use github.token only")
	}

	triggers.Raw = raw

	return workflow, triggers, problems, nil
}

// readsSecret reports a read of the secrets context in any value or key of the
// workflow. A step's run script is shell, so only an expression counts there:
// prose such as "no secrets." is not a read.
func readsSecret(node *yaml.Node, scripts map[*yaml.Node]bool) bool {
	if node.Kind == yaml.ScalarNode {
		pattern := secretsAccess
		if scripts[node] {
			pattern = secretsExpression
		}
		return pattern.MatchString(node.Value)
	}

	return slices.ContainsFunc(node.Content, func(child *yaml.Node) bool { return readsSecret(child, scripts) })
}

// stepScripts are the run values of the steps under jobs.<id>.steps, the only
// run scripts: a key named run anywhere else, such as in env, is not one. A
// file with an alias gets none, since an alias could reuse one where GitHub
// evaluates it.
func stepScripts(doc *yaml.Node) map[*yaml.Node]bool {
	scripts := map[*yaml.Node]bool{}
	if hasAlias(doc) {
		return scripts
	}
	for _, job := range childNodes(childNode(rootNode(doc), "jobs")) {
		for _, step := range itemNodes(childNode(job, "steps")) {
			if run := childNode(step, "run"); run != nil && run.Kind == yaml.ScalarNode {
				scripts[run] = true
			}
		}
	}

	return scripts
}

// hasAlias reports a YAML alias anywhere under node.
func hasAlias(node *yaml.Node) bool {
	return node.Kind == yaml.AliasNode || slices.ContainsFunc(node.Content, hasAlias)
}

// rootNode is a parsed document's top node, or nil for an empty one.
func rootNode(doc *yaml.Node) *yaml.Node {
	if len(doc.Content) == 0 {
		return nil
	}

	return doc.Content[0]
}

// childNode is the value under key in a mapping node, or nil.
func childNode(node *yaml.Node, key string) *yaml.Node {
	if node == nil || node.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(node.Content); i += 2 {
		if node.Content[i].Value == key {
			return node.Content[i+1]
		}
	}

	return nil
}

// childNodes are a mapping node's values, or none.
func childNodes(node *yaml.Node) []*yaml.Node {
	var values []*yaml.Node
	if node != nil && node.Kind == yaml.MappingNode {
		for i := 1; i < len(node.Content); i += 2 {
			values = append(values, node.Content[i])
		}
	}

	return values
}

// itemNodes are a sequence node's items, or none.
func itemNodes(node *yaml.Node) []*yaml.Node {
	if node == nil || node.Kind != yaml.SequenceNode {
		return nil
	}

	return node.Content
}

// onlyTrigger reports any trigger but want and decodes want's settings.
func onlyTrigger(rel, want string, on map[string]yaml.Node) (reviewTrigger, []string) {
	var problems []string
	for _, event := range slices.Sorted(maps.Keys(on)) {
		if event != want {
			problems = append(problems, fmt.Sprintf("%s: starts on %s; it must start on %s only", rel, event, want))
		}
	}
	var trigger reviewTrigger
	node, ok := on[want]
	if !ok {
		return trigger, append(problems, fmt.Sprintf("%s: must start on %s", rel, want))
	}
	if err := node.Decode(&trigger); err != nil {
		problems = append(problems, fmt.Sprintf("%s: cannot read its %s trigger: %v", rel, want, err))
	}

	return trigger, problems
}

// reviewEventProblems: the trigger starts on a submitted or dismissed review,
// holds no token and only echoes, so it never decides the check.
func reviewEventProblems(workflow *ciscan.Workflow, triggers reviewTriggers) []string {
	trigger, problems := onlyTrigger(ReviewEventFile, reviewEventOnly, triggers.On)
	if !slices.Equal(slices.Sorted(slices.Values(trigger.Types)), reviewEventTypes) {
		problems = append(problems, fmt.Sprintf("%s: %s must list types submitted and dismissed only", ReviewEventFile, reviewEventOnly))
	}
	if triggers.Name != reviewEventName {
		problems = append(problems, fmt.Sprintf("%s: must be named %q, the name review-check.yml chains on", ReviewEventFile, reviewEventName))
	}
	for _, name := range workflow.JobNames() {
		permissions := workflow.EffectivePermissions(name)
		if !permissions.Declared() || permissions.Shorthand != "" || len(permissions.Scopes) != 0 {
			problems = append(problems, fmt.Sprintf("%s: job %s must have permissions: {}", ReviewEventFile, name))
		}
		if steps := workflow.Jobs[name].Steps; len(steps) != 1 || !echoOnly.MatchString(strings.TrimSpace(steps[0].Run)) {
			problems = append(problems, fmt.Sprintf("%s: job %s must be one step that only echoes a plain string", ReviewEventFile, name))
		}
		problems = append(problems, reviewIfProblems(workflow, name, reviewEventIf)...)
	}

	return append(problems, extraKeyProblems(triggers.Raw)...)
}

// reviewIfProblems reports a job whose condition is not exactly want: any
// other one could skip a verdict or run a machine for each comment.
func reviewIfProblems(workflow *ciscan.Workflow, name, want string) []string {
	if workflow.Jobs[name].If == want {
		return nil
	}

	return []string{fmt.Sprintf("%s: job %s's if must be exactly %s", workflow.Path, name, want)}
}

// extraKeyProblems reports any key the trigger sets beyond reviewEventKeys,
// such as env, concurrency, shell, container or defaults, that could add a
// side effect or cancel a verdict's run.
func extraKeyProblems(raw []byte) []string {
	var file struct {
		Keys map[string]yaml.Node `yaml:",inline"`
		Jobs map[string]struct {
			Keys  map[string]yaml.Node   `yaml:",inline"`
			Steps []map[string]yaml.Node `yaml:"steps"`
		} `yaml:"jobs"`
	}
	if err := yaml.Unmarshal(raw, &file); err != nil {
		return []string{fmt.Sprintf("%s: cannot be read: %v", ReviewEventFile, err)}
	}
	problems := unexpectedKeys("workflow", "the workflow", file.Keys)
	for _, name := range slices.Sorted(maps.Keys(file.Jobs)) {
		job := file.Jobs[name]
		problems = append(problems, unexpectedKeys("job", "job "+name, job.Keys)...)
		for _, step := range job.Steps {
			problems = append(problems, unexpectedKeys("step", "a step of job "+name, step)...)
		}
	}

	return problems
}

// unexpectedKeys names the keys of one level outside its allowlist.
func unexpectedKeys(level, where string, keys map[string]yaml.Node) []string {
	var problems []string
	for _, key := range slices.Sorted(maps.Keys(keys)) {
		if !slices.Contains(reviewEventKeys[level], key) {
			problems = append(problems, fmt.Sprintf("%s: %s sets %s; the trigger may only echo", ReviewEventFile, where, key))
		}
	}

	return problems
}

// reviewCheckProblems: the verdict runs from main on the trigger's runs, with
// only the token it needs, and decides from the head commit and the bot.
func reviewCheckProblems(workflow *ciscan.Workflow, triggers reviewTriggers) []string {
	trigger, problems := onlyTrigger(ReviewCheckFile, reviewVerdictOnly, triggers.On)
	if !slices.Equal(trigger.Workflows, []string{reviewEventName}) || !slices.Equal(trigger.Types, []string{"completed"}) {
		problems = append(problems, fmt.Sprintf("%s: %s must list workflows [%s] and types [completed]", ReviewCheckFile, reviewVerdictOnly, reviewEventName))
	}
	if workflow.Concurrency.Group != reviewCheckGroup || workflow.Concurrency.CancelInProgress != false {
		problems = append(problems, fmt.Sprintf("%s: concurrency must be exactly group %s with cancel-in-progress: false, so a comment's run never cancels a verdict's", ReviewCheckFile, reviewCheckGroup))
	}
	for _, name := range workflow.JobNames() {
		problems = append(problems, reviewCheckJobProblems(workflow, name)...)
	}
	if !slices.ContainsFunc(workflow.JobNames(), func(name string) bool { return decidesFromHead(workflow.Jobs[name]) }) {
		problems = append(problems, fmt.Sprintf("%s: needs a run step with no if, first in its job, whose env sets HEAD_SHA to %s and BOT to %s and whose script has %s, and no < <( that hides a failure",
			ReviewCheckFile, reviewHeadSHA, ReviewBot, strings.Join(verdictPins, ", ")))
	}

	return problems
}

// reviewCheckJobProblems reports one verdict job whose condition, concurrency,
// needs or permissions could skip, cancel or over-privilege the verdict.
func reviewCheckJobProblems(workflow *ciscan.Workflow, name string) []string {
	problems := reviewIfProblems(workflow, name, reviewCheckIf)
	job := workflow.Jobs[name]
	if !job.Concurrency.IsZero() {
		problems = append(problems, fmt.Sprintf("%s: job %s must have no concurrency, which could cancel another head's verdict", ReviewCheckFile, name))
	}
	if !job.Needs.IsZero() {
		problems = append(problems, fmt.Sprintf("%s: job %s must have no needs: a failed one would skip the verdict", ReviewCheckFile, name))
	}
	permissions := workflow.EffectivePermissions(name)
	if permissions.Shorthand != "" || !maps.Equal(permissions.Scopes, reviewCheckPermissions) {
		problems = append(problems, fmt.Sprintf("%s: job %s's permissions must be exactly checks: write, contents: read, pull-requests: read, statuses: write", ReviewCheckFile, name))
	}

	return problems
}

// decidesFromHead reports an unconditional first step (an earlier failure would
// skip it) pinned to the run's head commit and the bot, failing on any gh failure.
func decidesFromHead(job ciscan.Job) bool {
	if len(job.Steps) == 0 {
		return false
	}
	step := &job.Steps[0]
	pinned := step.If == "" && strings.TrimSpace(step.Env["HEAD_SHA"]) == reviewHeadSHA && strings.TrimSpace(step.Env["BOT"]) == ReviewBot

	return pinned && !strings.Contains(step.Run, "< <(") && !slices.ContainsFunc(verdictPins, func(pin string) bool { return !strings.Contains(step.Run, pin) })
}

// reviewSafetyProblems: both workflows run for forks' reviews, so no step
// uses an action, checks out code or puts an expression in its script.
func reviewSafetyProblems(workflow *ciscan.Workflow) []string {
	var problems []string
	for _, name := range workflow.JobNames() {
		steps := workflow.Jobs[name].Steps
		for i := range steps {
			problems = append(problems, reviewStepProblems(workflow.Path, name, &steps[i])...)
		}
	}

	return problems
}

// reviewStepProblems reports one step that uses an action, checks out code
// or interpolates an expression into its run script.
func reviewStepProblems(rel, job string, step *ciscan.Step) []string {
	var problems []string
	if step.Uses != "" {
		problems = append(problems, fmt.Sprintf("%s: job %s uses %s; the review workflows use no action, only the runner's gh and jq", rel, job, step.Uses))
	}
	if gitCheckout.MatchString(step.Run) {
		problems = append(problems, fmt.Sprintf("%s: job %s checks out code; the review workflows only read the reviews", rel, job))
	}
	if strings.Contains(step.Run, "${{") {
		problems = append(problems, fmt.Sprintf("%s: job %s puts an expression in a run script; pass it through env", rel, job))
	}

	return problems
}
