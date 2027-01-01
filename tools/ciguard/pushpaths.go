package ciguard

import (
	"fmt"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

// Spec: specs/ci/path-filters.feature

// PushPaths checks that a workflow filtering both its pull requests and its
// pushes to main by path starts on main for every path that starts it on a pull
// request. A push without paths starts on every commit.
func PushPaths(root string) ([]string, error) {
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, workflow := range workflows {
		push := workflow.On.Push.Paths
		if len(push) == 0 {
			continue
		}
		missing := slices.DeleteFunc(slices.Clone(workflow.On.PullRequest.Paths), func(path string) bool {
			return slices.Contains(push, path)
		})
		if len(missing) > 0 {
			problems = append(problems, fmt.Sprintf("%s: on.push.paths misses %s, so main skips a change pull requests check", workflow.Path, strings.Join(missing, ", ")))
		}
	}

	return problems, nil
}
