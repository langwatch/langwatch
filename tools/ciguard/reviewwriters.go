package ciguard

import (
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

var (
	// checkRunAPI is a call that posts a check run, through REST or GraphQL.
	checkRunAPI = regexp.MustCompile(`(?i)check[-_]runs|checks\.(create|update)|(create|update)CheckRun`)
	// reviewStatus posts a commit status with the context "review", which could satisfy the check too.
	reviewStatus = regexp.MustCompile(`(?im)(?:^|[^\w-])["']?context["']?\s*[:=]\s*["']?review["']?(?:\s|$|[,})])|^\s*review=\$\{\{`)
)

type rawJobs struct {
	Jobs map[string]struct {
		Name     string    `yaml:"name"`
		Strategy yaml.Node `yaml:"strategy"`
	} `yaml:"jobs"`
}

// reviewJobs names every workflow job whose key or name is "review", or whose
// name is an expression that could become "review".
func reviewJobs(root string) ([]string, error) {
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, workflow := range workflows {
		found, err := workflowReviewJobs(root, workflow.Path)
		if err != nil {
			return nil, err
		}
		problems = append(problems, found...)
	}

	return problems, nil
}

// workflowReviewJobs is reviewJobs for one workflow file.
func workflowReviewJobs(root, rel string) ([]string, error) {
	raw, err := os.ReadFile(filepath.Join(root, rel))
	if err != nil {
		return nil, err
	}
	var jobs rawJobs
	if err := yaml.Unmarshal(raw, &jobs); err != nil {
		return nil, fmt.Errorf("parse %s: %w", rel, err)
	}
	var problems []string
	for _, name := range slices.Sorted(maps.Keys(jobs.Jobs)) {
		job := jobs.Jobs[name]
		if name == ReviewCheck || strings.TrimSpace(job.Name) == ReviewCheck || runtimeReviewName(job.Name, &job.Strategy) {
			problems = append(problems, fmt.Sprintf("%s: job %s posts a %q check; only %s may post it", rel, name, ReviewCheck, ReviewCheckFile))
		}
	}

	return problems, nil
}

// runtimeReviewName reports a name with an expression that mentions review,
// or reads a matrix that holds the value review.
func runtimeReviewName(name string, strategy *yaml.Node) bool {
	if !strings.Contains(name, "${{") {
		return false
	}

	return strings.Contains(strings.ToLower(name), ReviewCheck) || holdsScalar(strategy, ReviewCheck)
}

// holdsScalar reports whether any scalar under node equals value.
func holdsScalar(node *yaml.Node, value string) bool {
	if node.Kind == yaml.ScalarNode {
		return strings.EqualFold(strings.TrimSpace(node.Value), value)
	}

	return slices.ContainsFunc(node.Content, func(child *yaml.Node) bool { return holdsScalar(child, value) })
}

// checkWriters names every workflow job other than the verdict's that is
// granted checks: write, by scope or by write-all, in any quoting.
func checkWriters(root string) ([]string, error) {
	workflows, err := ciscan.LoadAll(root)
	if err != nil {
		return nil, err
	}
	var problems []string
	for _, workflow := range workflows {
		if workflow.Path == ReviewCheckFile {
			continue
		}
		grants := []ciscan.Permissions{workflow.Permissions}
		for _, name := range workflow.JobNames() {
			grants = append(grants, workflow.Jobs[name].Permissions)
		}
		if slices.ContainsFunc(grants, grantsChecks) {
			problems = append(problems, fmt.Sprintf("%s: grants checks: write; only %s may, or it could post %q", workflow.Path, ReviewCheckFile, ReviewCheck))
		}
	}

	return problems, nil
}

// grantsChecks reports a permissions block that lets the token write checks.
func grantsChecks(permissions ciscan.Permissions) bool {
	shorthand := strings.TrimSpace(permissions.Shorthand)
	scope := strings.TrimSpace(permissions.Scopes["checks"])

	return shorthand == "write-all" || (scope != "" && scope != "read" && scope != "none")
}

// reviewPosters names every file under .github other than the verdict that
// calls the check-runs API or posts a commit status with the context review.
func reviewPosters(root string) ([]string, error) {
	var problems []string
	err := filepath.WalkDir(filepath.Join(root, ".github"), func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		found, err := filePosters(root, path)
		problems = append(problems, found...)

		return err
	})
	if slices.Contains(PRRequired, ReviewCheck) {
		problems = append(problems, fmt.Sprintf("ciguard: PRRequired lists %q, so ci-complete would post it", ReviewCheck))
	}

	return problems, err
}

// filePosters is reviewPosters for one file.
func filePosters(root, path string) ([]string, error) {
	rel, err := filepath.Rel(root, path)
	if err != nil || filepath.ToSlash(rel) == ReviewCheckFile {
		return nil, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	rel = filepath.ToSlash(rel)
	var problems []string
	if checkRunAPI.Match(raw) {
		problems = append(problems, fmt.Sprintf("%s: can post a check run; only %s may, or it could post %q", rel, ReviewCheckFile, ReviewCheck))
	}
	if reviewStatus.Match(raw) {
		problems = append(problems, fmt.Sprintf("%s: posts a commit status named %q; only %s may post that check", rel, ReviewCheck, ReviewCheckFile))
	}

	return problems, nil
}
