package ciguard

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// Spec: specs/ci/path-filters.feature

// asksForEvent matches a condition that tells a scheduled run from a push.
var asksForEvent = regexp.MustCompile(`'(schedule|push)'|github\.event\.schedule`)

// eventInGroup matches the event name as a part of its own. A condition on it does not
// count: it can give a push and a schedule the same group.
var eventInGroup = regexp.MustCompile(`\$\{\{\s*github\.event_name\s*\}\}`)

// ScheduledRuns checks that a push to main cannot cancel a scheduled run that does
// more than the push: both run on main's ref, so a group without the event name puts
// them together. A workflow whose jobs run alike on both events may share its group.
func ScheduledRuns(root string) ([]string, error) {
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, workflow := range workflows {
		if !pushCancelsSchedule(workflow) {
			continue
		}
		if different := jobsAskingForEvent(workflow); len(different) > 0 {
			problems = append(problems, fmt.Sprintf(
				"%s: a push to main cancels the scheduled run, and %s runs differently on the two; put ${{ github.event_name }} in the concurrency group",
				workflow.Path, strings.Join(different, ", ")))
		}
	}

	return problems, nil
}

func pushCancelsSchedule(workflow *ciscan.Workflow) bool {
	events := workflow.On.Events

	return slices.Contains(events, "schedule") && slices.Contains(events, "push") &&
		mayCancel(workflow.Concurrency) && !eventInGroup.MatchString(workflow.Concurrency.Group)
}

// mayCancel counts an expression as canceling: only the run itself can evaluate it.
func mayCancel(concurrency ciscan.Concurrency) bool {
	expression, _ := concurrency.CancelInProgress.(string)

	return concurrency.CancelsInProgress() || strings.Contains(expression, "${{")
}

func jobsAskingForEvent(workflow *ciscan.Workflow) []string {
	return slices.DeleteFunc(workflow.JobNames(), func(name string) bool {
		job := workflow.Jobs[name]

		return !asksForEvent.MatchString(job.If) && !slices.ContainsFunc(job.Steps, func(step ciscan.Step) bool {
			return asksForEvent.MatchString(step.If)
		})
	})
}
