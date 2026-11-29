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
	// ReviewCheckFile posts the required "review" check from main.
	ReviewCheckFile = ".github/workflows/review-check.yml"
	// ReviewCheck is the check main's ruleset requires.
	ReviewCheck = "review"
	// ReviewBot is the Laze review bot whose approval of the head passes it.
	ReviewBot         = "laze-agents[bot]"
	reviewEventName   = "review event"
	reviewHeadSHA     = "${{ github.event.workflow_run.head_sha }}"
	reviewEventOnly   = "pull_request_review"
	reviewVerdictOnly = "workflow_run"
)

// reviewCheckPermissions are all the verdict job may hold.
var reviewCheckPermissions = map[string]string{"checks": "write", "contents": "read", "pull-requests": "read"}

var (
	gitCheckout   = regexp.MustCompile(`\b(git (checkout|clone|fetch|switch)|gh (pr|repo) (checkout|clone))\b`)
	secretsAccess = regexp.MustCompile(`\bsecrets\s*[.\[]`)
)

type reviewTriggers struct {
	Name string               `yaml:"name"`
	On   map[string]yaml.Node `yaml:"on"`
}

type reviewTrigger struct {
	Types     []string `yaml:"types"`
	Workflows []string `yaml:"workflows"`
}

// ReviewGate checks that the required "review" check comes only from
// review-check.yml, which runs from main on each submitted review and posts it
// from the head's verdict. No workflow has a job checked as "review".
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
	others, err := reviewJobs(root)
	if err != nil {
		return nil, err
	}

	return append(problems, others...), nil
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
	var triggers reviewTriggers
	if err := yaml.Unmarshal(raw, &triggers); err != nil {
		return nil, reviewTriggers{}, nil, fmt.Errorf("parse %s: %w", rel, err)
	}
	problems := reviewSafetyProblems(workflow)
	if secretsAccess.Match(raw) {
		problems = append(problems, rel+": reads a secret; the review workflows use github.token only")
	}

	return workflow, triggers, problems, nil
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

// reviewEventProblems: the trigger starts on a submitted review only and
// holds no token, so it can never be what decides the check.
func reviewEventProblems(workflow *ciscan.Workflow, triggers reviewTriggers) []string {
	trigger, problems := onlyTrigger(ReviewEventFile, reviewEventOnly, triggers.On)
	if !slices.Equal(trigger.Types, []string{"submitted"}) {
		problems = append(problems, fmt.Sprintf("%s: %s must list types [submitted] only", ReviewEventFile, reviewEventOnly))
	}
	if triggers.Name != reviewEventName {
		problems = append(problems, fmt.Sprintf("%s: must be named %q, the name review-check.yml chains on", ReviewEventFile, reviewEventName))
	}
	for _, name := range workflow.JobNames() {
		permissions := workflow.EffectivePermissions(name)
		if !permissions.Declared() || permissions.Shorthand != "" || len(permissions.Scopes) != 0 {
			problems = append(problems, fmt.Sprintf("%s: job %s must have permissions: {}", ReviewEventFile, name))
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
	for _, name := range workflow.JobNames() {
		permissions := workflow.EffectivePermissions(name)
		if permissions.Shorthand != "" || !maps.Equal(permissions.Scopes, reviewCheckPermissions) {
			problems = append(problems, fmt.Sprintf("%s: job %s's permissions must be exactly checks: write, contents: read, pull-requests: read", ReviewCheckFile, name))
		}
	}
	if !slices.ContainsFunc(workflow.JobNames(), func(name string) bool { return decidesFromHead(workflow.Jobs[name]) }) {
		problems = append(problems, fmt.Sprintf("%s: needs a run step whose env sets HEAD_SHA to %s and BOT to %s and whose script reads both", ReviewCheckFile, reviewHeadSHA, ReviewBot))
	}

	return problems
}

// decidesFromHead reports a step pinned to the run's head commit and the bot.
func decidesFromHead(job ciscan.Job) bool {
	for i := range job.Steps {
		step := &job.Steps[i]
		if strings.TrimSpace(step.Env["HEAD_SHA"]) == reviewHeadSHA && strings.TrimSpace(step.Env["BOT"]) == ReviewBot &&
			strings.Contains(step.Run, "$HEAD_SHA") && strings.Contains(step.Run, "$BOT") {
			return true
		}
	}

	return false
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

// reviewJobs names every workflow job GitHub would report as "review": the
// check comes from review-check.yml's API call only.
func reviewJobs(root string) ([]string, error) {
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, workflow := range workflows {
		for _, name := range workflow.JobNames() {
			if checkName(name, workflow.Jobs[name]) == ReviewCheck {
				problems = append(problems, fmt.Sprintf("%s: job %s posts a %q check; only %s may post it", workflow.Path, name, ReviewCheck, ReviewCheckFile))
			}
		}
	}

	return problems, nil
}

// checkName is the name GitHub reports a job's check under: its name, or its
// key when it has none.
func checkName(key string, job ciscan.Job) string {
	if name := strings.TrimSpace(job.Name); name != "" {
		return name
	}

	return key
}
