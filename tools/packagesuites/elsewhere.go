package packagesuites

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

var workflowFile = regexp.MustCompile(`[\w.-]+\.ya?ml`)

// UnrunElsewhere is one annotation per script the register says another workflow runs, when the
// line names no workflow or the workflow has no step that runs the script.
func UnrunElsewhere(entries []RegisterEntry, root string) []string {
	var lines []string
	refuseEntry := func(problem string) {
		lines = append(lines, "::error file=.github/package-suites.excluded::"+problem)
	}
	for _, entry := range entries {
		name := workflowFile.FindString(entry.Reason)
		if name == "" {
			refuseEntry(fmt.Sprintf("'%s' names no workflow file. Say which one runs its scripts.", entry.Name))
			continue
		}
		workflow, err := ciscan.Load(root, ".github/workflows/"+name)
		if err != nil {
			refuseEntry(fmt.Sprintf("'%s' names %s, which cannot be read: %v", entry.Name, name, err))
			continue
		}
		for _, script := range entry.Scripts {
			if !runsScript(workflow, script) {
				refuseEntry(fmt.Sprintf("%s has no step that runs '%s' of %s, so no job runs it. Add the step, or take the script off the line.", name, script, entry.Name))
			}
		}
	}
	return lines
}

// runsScript is whether a step runs the script by name. A unit suite may also be run by its
// vitest command, which is how the applications' own job shards it.
func runsScript(workflow *ciscan.Workflow, script string) bool {
	for name := range workflow.Jobs {
		if slices.ContainsFunc(workflow.Jobs[name].Steps, func(step ciscan.Step) bool {
			return slices.Contains(strings.Fields(step.Run), script) || (LaneOf(script) == laneShared && strings.Contains(step.Run, "exec vitest run"))
		}) {
			return true
		}
	}
	return false
}
