package packagesuites

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// ShardSeconds is the suite time worth a shard of its own: each one spends about three minutes
// on its checkout, install, datastores and upgrade before its first suite.
const ShardSeconds = 420.0

// Selection is what the affected job tells package-suites and test-unit: which projects, over
// which shards.
type Selection struct {
	Projects []string
	Shards   []int
}

// unitApps are the applications test-unit runs a job for, by their package.
var unitApps = []struct{ name, pkg string }{
	{"platform-api", "@langwatch/platform-api"},
	{"worker", "@langwatch/worker"},
	{"ui", "@langwatch/ui"},
}

// apps are the applications the change reaches, or the api alone: the job always runs one.
func (s Selection) apps() []string {
	var apps []string
	for _, app := range unitApps {
		if slices.Contains(s.Projects, app.pkg) {
			apps = append(apps, app.name)
		}
	}
	if apps == nil {
		return []string{unitApps[0].name}
	}
	return apps
}

// Outputs are the selection's GITHUB_OUTPUT lines.
func (s Selection) Outputs() (string, error) {
	projects, err := json.Marshal(s.Projects)
	if err != nil {
		return "", err
	}
	shards, err := json.Marshal(s.Shards)
	if err != nil {
		return "", err
	}
	apps, err := json.Marshal(s.apps())
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("projects=%s\nshards=%s\napps=%s\n", projects, shards, apps), nil
}

// Change is a pull request's changed files, the graph they are placed in and the shard limit.
type Change struct {
	Graph     *Graph
	Files     []string
	MaxShards int
}

// Select keeps the projects of Nx's affected list (PACKAGE_SUITES_ONLY) the change can reach, and
// lists the shards their suites need.
func Select(in Inputs, change Change) (Selection, error) {
	affected, err := ParseOnly(in.Env.Only)
	if err != nil {
		return Selection{}, refuse("::error::" + err.Error())
	}
	if affected == nil {
		return Selection{}, refuse("::error::PACKAGE_SUITES_ONLY is empty: there is no affected list to narrow.")
	}
	if reached, known := change.Graph.Reached(change.Files); known {
		for name := range affected {
			if !reached[name] {
				delete(affected, name)
			}
		}
	}
	selection := Selection{Projects: sortedNames(affected)}
	only, err := json.Marshal(selection.Projects)
	if err != nil {
		return Selection{}, err
	}
	in.Env.Only = string(only)
	selection.Shards, err = shardsFor(in, change.MaxShards)
	return selection, err
}

func sortedNames(set map[string]bool) []string {
	names := make([]string, 0, len(set))
	for name := range set {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// shardsFor numbers the fewest shards that end no later than maxShards would, or than ShardSeconds.
func shardsFor(in Inputs, maxShards int) ([]int, error) {
	in.Env.Shard = fmt.Sprintf("1/%d", maxShards)
	plan, err := Prepare(in)
	if err != nil {
		return nil, err
	}
	longest := max(ShardSeconds, slices.Max(plan.Walls))
	for total := 1; total < maxShards; total++ {
		if _, walls := BalanceByWallTime(plan.Units, plan.WeightOf, Sharding{Concurrency: plan.Concurrency, Total: total, FirstShardSeconds: plan.FirstShardSeconds}); slices.Max(walls) <= longest {
			return numbered(total), nil
		}
	}
	return numbered(maxShards), nil
}

func numbered(total int) []int {
	shards := make([]int, total)
	for i := range shards {
		shards[i] = i + 1
	}
	return shards
}

// ChangedFiles reads `git diff --name-only` output, one path per line.
func ChangedFiles(source string) []string {
	return strings.FieldsFunc(source, func(r rune) bool { return r == '\n' || r == '\r' })
}
