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
	// ReviewGateFile is the one workflow that posts the check main's ruleset
	// requires as "review".
	ReviewGateFile = ".github/workflows/review-gate.yml"
	// ReviewCheck is that check's name, the job's name GitHub reports it under.
	ReviewCheck = "review"
	// ReviewBot is the Laze review bot whose approval of the head passes it.
	ReviewBot          = "laze-agents[bot]"
	reviewEvent        = "pull_request_review"
	reviewHeadSHA      = "github.event.pull_request.head.sha"
	reviewAuthor       = "github.event.pull_request.user.login"
	reviewPullRequests = "pull-requests"
)

// reviewTypes are the review activities that change the verdict: a new
// review and a dismissed one.
var reviewTypes = []string{"submitted", "dismissed"}

// gitCheckout matches a run line that fetches the pull request's code.
var gitCheckout = regexp.MustCompile(`\b(git (checkout|clone|fetch|switch)|gh (pr|repo) (checkout|clone))\b`)

type reviewGateFile struct {
	On map[string]yaml.Node `yaml:"on"`
}

// ReviewGate checks that the required "review" check reflects a real review.
// review-gate.yml starts only on pull_request_review, its "review" job pins the
// head commit and the review bot, and it reads the reviews with a read-only
// token and never checks out the pull request's code or reads a secret, so it
// is safe on a fork. No other workflow posts a "review" check: one a push
// starts would pass without any review, or go red and stop the bot's wake.
func ReviewGate(root string) ([]string, error) {
	if _, err := os.Stat(filepath.Join(root, ReviewGateFile)); errors.Is(err, fs.ErrNotExist) {
		return []string{ReviewGateFile + ": missing, so nothing posts the required review check"}, nil
	}
	workflow, err := ciscan.Load(root, ReviewGateFile)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(filepath.Join(root, ReviewGateFile))
	if err != nil {
		return nil, err
	}
	var triggers reviewGateFile
	if err := yaml.Unmarshal(raw, &triggers); err != nil {
		return nil, fmt.Errorf("parse %s: %w", ReviewGateFile, err)
	}

	problems := reviewTriggerProblems(triggers.On)
	problems = append(problems, reviewJobProblems(workflow)...)
	problems = append(problems, reviewSafetyProblems(workflow, string(raw))...)
	others, err := otherReviewChecks(root)
	if err != nil {
		return nil, err
	}

	return append(problems, others...), nil
}

// reviewTriggerProblems: the gate starts on a submitted or dismissed review
// and on nothing else, a push least of all.
func reviewTriggerProblems(on map[string]yaml.Node) []string {
	var problems []string
	for _, event := range slices.Sorted(maps.Keys(on)) {
		if event != reviewEvent {
			problems = append(problems, fmt.Sprintf("%s: starts on %s; it must start on %s only, so a push leaves the check pending instead of passing or failing it", ReviewGateFile, event, reviewEvent))
		}
	}
	node, ok := on[reviewEvent]
	if !ok {
		return append(problems, fmt.Sprintf("%s: must start on %s", ReviewGateFile, reviewEvent))
	}
	var trigger struct {
		Types []string `yaml:"types"`
	}
	if err := node.Decode(&trigger); err != nil || !slices.Contains(trigger.Types, reviewTypes[0]) || !slices.Contains(trigger.Types, reviewTypes[1]) {
		problems = append(problems, fmt.Sprintf("%s: %s must list types %s", ReviewGateFile, reviewEvent, strings.Join(reviewTypes, " and ")))
	}

	return problems
}

// reviewJobProblems: a job checked as "review" decides from the head commit
// and the review bot, with nothing but read access to pull requests.
func reviewJobProblems(workflow *ciscan.Workflow) []string {
	job, ok := workflow.Jobs[ReviewCheck]
	if !ok || checkName(ReviewCheck, job) != ReviewCheck {
		return []string{fmt.Sprintf("%s: needs a job %q named %q, the check main's ruleset requires", ReviewGateFile, ReviewCheck, ReviewCheck)}
	}
	var problems []string
	permissions := workflow.EffectivePermissions(ReviewCheck)
	if permissions.Shorthand != "" || len(permissions.Scopes) != 1 || permissions.Scopes[reviewPullRequests] != "read" {
		problems = append(problems, fmt.Sprintf("%s: the review job's permissions must be exactly %s: read", ReviewGateFile, reviewPullRequests))
	}
	want := map[string]string{"HEAD_SHA": "${{ " + reviewHeadSHA + " }}", "AUTHOR": "${{ " + reviewAuthor + " }}", "BOT": ReviewBot}
	pinned := slices.ContainsFunc(job.Steps, func(step ciscan.Step) bool {
		for key, value := range want {
			if strings.TrimSpace(step.Env[key]) != value {
				return false
			}
		}

		return strings.TrimSpace(step.Run) != ""
	})
	if !pinned {
		problems = append(problems, fmt.Sprintf("%s: the review job needs a run step whose env sets HEAD_SHA to ${{ %s }}, AUTHOR to ${{ %s }} and BOT to %s", ReviewGateFile, reviewHeadSHA, reviewAuthor, ReviewBot))
	}

	return problems
}

// reviewSafetyProblems: the gate runs for fork pull requests too, so it
// neither checks out their code nor reads a secret, and no run line
// interpolates an expression a pull request controls.
func reviewSafetyProblems(workflow *ciscan.Workflow, raw string) []string {
	var problems []string
	for _, name := range workflow.JobNames() {
		steps := workflow.Jobs[name].Steps
		for i := range steps {
			problems = append(problems, reviewStepProblems(name, &steps[i])...)
		}
	}
	if strings.Contains(raw, "secrets.") {
		problems = append(problems, ReviewGateFile+": reads a secret; the review gate uses github.token only")
	}

	return problems
}

// reviewStepProblems reports a step of the gate's job that checks out code or
// puts an expression in its run script.
func reviewStepProblems(job string, step *ciscan.Step) []string {
	var problems []string
	if strings.HasPrefix(step.Uses, "actions/checkout@") || gitCheckout.MatchString(step.Run) {
		problems = append(problems, fmt.Sprintf("%s: job %s checks out code; the review gate must only read the reviews", ReviewGateFile, job))
	}
	if strings.Contains(step.Run, "${{") {
		problems = append(problems, fmt.Sprintf("%s: job %s puts an expression in a run script; pass it through env", ReviewGateFile, job))
	}

	return problems
}

// otherReviewChecks names every other workflow job GitHub would report as
// "review".
func otherReviewChecks(root string) ([]string, error) {
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, workflow := range workflows {
		if filepath.ToSlash(workflow.Path) == ReviewGateFile {
			continue
		}
		for _, name := range workflow.JobNames() {
			if checkName(name, workflow.Jobs[name]) == ReviewCheck {
				problems = append(problems, fmt.Sprintf("%s: job %s posts a %q check; only %s may, or a push passes the required check without a review", workflow.Path, name, ReviewCheck, ReviewGateFile))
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
