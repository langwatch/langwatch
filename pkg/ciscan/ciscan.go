// Package ciscan reads this repository's GitHub Actions workflows into a
// shape the CI guards under tools/ciguard can assert against.
//
// The guards exist because CI has behavior of its own — how it checks out,
// which toolchain it compiles with — and that behavior regresses silently.
// Nothing breaks when a new job forgets the sparse-checkout or pins a Go
// version by hand; CI just gets slower, or builds with a toolchain the module
// never asked for, and nobody notices until somebody measures it again.
package ciscan

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// Step is one entry in a job's `steps:` list. Only the fields the guards read
// are modeled; everything else in a workflow is deliberately ignored.
type Step struct {
	ID   string            `yaml:"id"`
	Name string            `yaml:"name"`
	Run  string            `yaml:"run"`
	If   string            `yaml:"if"`
	Uses string            `yaml:"uses"`
	With map[string]any    `yaml:"with"`
	Env  map[string]string `yaml:"env"`

	// WorkingDirectory is the step's working-directory, empty when unset.
	WorkingDirectory string `yaml:"working-directory"`

	// ContinueOnError is a bool or an expression string; a guard that needs a
	// step to fail the job treats anything but a literal false as set.
	ContinueOnError any `yaml:"continue-on-error"`

	// TimeoutMinutes is a number or an expression string; nil when unset.
	TimeoutMinutes any `yaml:"timeout-minutes"`

	// UsesComment is the trailing `# <version>` comment on the `uses:` line.
	// yaml keeps it on the node but drops it from Uses, and the pin guard needs
	// it to assert every SHA pin documents the version it points at. Empty when
	// the line carries no comment. Populated by UnmarshalYAML from the decoded
	// node, so — unlike a raw text scan — it is immune to a quoted value and to
	// `uses:` text that appears inside a run: script rather than as a real step.
	UsesComment string `yaml:"-"`

	// Line and EndLine are the 1-based source lines the step's mapping starts
	// and ends on, so a guard can attribute raw-text findings to the step that
	// holds them. EndLine is the last line any of the step's nodes starts on,
	// which undercounts a trailing multi-line block scalar; a guard reading it
	// to permit lines therefore errs towards reporting, never towards hiding.
	Line    int `yaml:"-"`
	EndLine int `yaml:"-"`
}

// UnmarshalYAML decodes the modeled step fields, then separately recovers the
// trailing comment on the `uses:` line so the pin guard can read it.
func (s *Step) UnmarshalYAML(node *yaml.Node) error {
	type plainStep Step
	var plain plainStep
	if err := node.Decode(&plain); err != nil {
		return err
	}
	*s = Step(plain)
	s.UsesComment = usesLineComment(node)
	s.Line = node.Line
	s.EndLine = lastLine(node)

	return nil
}

// lastLine returns the greatest start line of node and its descendants.
func lastLine(node *yaml.Node) int {
	last := node.Line
	for _, child := range node.Content {
		if line := lastLine(child); line > last {
			last = line
		}
	}

	return last
}

// GrantsWrite reports whether the block grants write on scope, counting the
// write-all shorthand.
func (p Permissions) GrantsWrite(scope string) bool {
	return p.Shorthand == "write-all" || p.Scopes[scope] == "write"
}

// Declared reports whether a permissions block was written at all.
func (p Permissions) Declared() bool {
	return p.Scopes != nil || p.Shorthand != ""
}

// EffectivePermissions returns the job's own permissions block when it
// declares one, else the workflow-level block: GitHub replaces, never merges,
// the workflow block with a job-level one.
func (w *Workflow) EffectivePermissions(jobName string) Permissions {
	if job, ok := w.Jobs[jobName]; ok && job.Permissions.Declared() {
		return job.Permissions
	}

	return w.Permissions
}

// usesLineComment returns the trailing comment on the mapping's `uses:` entry,
// with the leading `#` and surrounding space stripped, or "" when there is
// none. yaml attaches a same-line trailing comment to the value node; some
// shapes leave it on the key, so both are checked.
func usesLineComment(mapping *yaml.Node) string {
	if mapping.Kind != yaml.MappingNode {
		return ""
	}
	for i := 0; i+1 < len(mapping.Content); i += 2 {
		key, value := mapping.Content[i], mapping.Content[i+1]
		if key.Value != "uses" {
			continue
		}
		for _, raw := range []string{value.LineComment, key.LineComment} {
			if comment := strings.TrimSpace(strings.TrimPrefix(raw, "#")); comment != "" {
				return comment
			}
		}
	}

	return ""
}

// Job is one entry under `jobs:`. If is the job-level `if:` condition, read as
// literal text rather than evaluated — a guard's job is to notice a gate
// clause disappearing, not to re-implement GitHub's expression language.
// Permissions is the job's own `permissions:` block, which GitHub uses to
// replace (not merge with) the workflow-level block when present. Needs stays
// a yaml.Node because GitHub accepts a scalar or a list.
type Job struct {
	Name  string    `yaml:"name"`
	Needs yaml.Node `yaml:"needs"`
	If    string    `yaml:"if"`
	// Outputs maps each job output to its expression, read as literal text.
	Outputs map[string]string `yaml:"outputs"`
	// TimeoutMinutes is a number or an expression string; nil when unset.
	TimeoutMinutes any               `yaml:"timeout-minutes"`
	Permissions    Permissions       `yaml:"permissions"`
	Env            map[string]string `yaml:"env"`
	Concurrency    yaml.Node         `yaml:"concurrency"`
	// Services names the job's service containers; their settings are not modeled.
	Services map[string]yaml.Node `yaml:"services"`
	Strategy Strategy             `yaml:"strategy"`
	Defaults Defaults             `yaml:"defaults"`
	Steps    []Step               `yaml:"steps"`
}

// Strategy is a job's strategy block. The matrix is a mapping of lists and
// expressions, or one expression, so it stays a yaml.Node.
type Strategy struct {
	Matrix yaml.Node `yaml:"matrix"`
}

// Defaults is a job's defaults block.
type Defaults struct {
	Run struct {
		// WorkingDirectory is where a step runs that names no directory itself.
		WorkingDirectory string `yaml:"working-directory"`
	} `yaml:"run"`
}

// PullRequest is the `on.pull_request` trigger, the event types that fire it
// and the paths that start it.
type PullRequest struct {
	Types []string `yaml:"types"`
	Paths []string `yaml:"paths"`
}

// Push is the `on.push` trigger and the paths that start it.
type Push struct {
	Paths []string `yaml:"paths"`
}

// On models the workflow `on:` triggers the guards read.
type On struct {
	// Events names every trigger, in whichever form `on:` is written.
	Events      []string    `yaml:"-"`
	PullRequest PullRequest `yaml:"pull_request"`
	Push        Push        `yaml:"push"`
}

// UnmarshalYAML decodes the mapping form of `on:`. GitHub's shorthand forms,
// `on: [push]` (a sequence) and `on: push` (a scalar), yield their event names
// alone and no error: one file in shorthand must not fail the guards that read
// another workflow.
func (o *On) UnmarshalYAML(node *yaml.Node) error {
	switch node.Kind {
	case yaml.ScalarNode:
		o.Events = []string{node.Value}

		return nil
	case yaml.SequenceNode:
		return node.Decode(&o.Events)
	case yaml.MappingNode:
	default:
		return nil
	}
	type plainOn On
	var plain plainOn
	if err := node.Decode(&plain); err != nil {
		return err
	}
	*o = On(plain)
	for i := 0; i < len(node.Content); i += 2 {
		o.Events = append(o.Events, node.Content[i].Value)
	}

	return nil
}

// Concurrency models the workflow-level `concurrency:` block: the group runs
// share, and whether a superseded run is canceled.
type Concurrency struct {
	Group            string `yaml:"group"`
	CancelInProgress any    `yaml:"cancel-in-progress"`
}

// UnmarshalYAML decodes the mapping form of `concurrency:` and tolerates the
// scalar shorthand — `concurrency: some-group` — by yielding no data instead
// of an error, so a workflow written that way does not fail a LoadAll that
// only needs some other file.
func (c *Concurrency) UnmarshalYAML(node *yaml.Node) error {
	if node.Kind != yaml.MappingNode {
		return nil
	}
	type plainConcurrency Concurrency
	var plain plainConcurrency
	if err := node.Decode(&plain); err != nil {
		return err
	}
	*c = Concurrency(plain)

	return nil
}

// CancelsInProgress reports whether cancel-in-progress is set to true,
// accepting YAML's unquoted form and the quoted string form. Anything absent,
// false, or not recognizably true — a typo like `ture` included — reads as
// false, which is exactly what the guard needs to know: a superseded run is
// left alive.
func (c Concurrency) CancelsInProgress() bool {
	switch typed := c.CancelInProgress.(type) {
	case bool:
		return typed
	case string:
		return strings.EqualFold(typed, "true")
	}

	return false
}

// Permissions models a `permissions:` block at either workflow or job level.
// GitHub accepts either a per-scope mapping (`contents: write`) or a shorthand
// string (`read-all` / `write-all`); modeling only the mapping form turned
// the shorthand into a decode error that failed LoadAll for every guard —
// the same failure mode On and Concurrency were fixed for. Scopes holds the
// mapping form, keyed by scope with its grant. Shorthand holds the string
// form. Both are zero when the workflow declares no permissions block.
type Permissions struct {
	Scopes    map[string]string
	Shorthand string
}

// UnmarshalYAML decodes the mapping form of `permissions:` into Scopes and
// the scalar shorthand form into Shorthand, tolerating either so a workflow
// written with the shorthand does not fail a LoadAll that only needs some
// other file.
func (p *Permissions) UnmarshalYAML(node *yaml.Node) error {
	switch node.Kind {
	case yaml.MappingNode:
		return node.Decode(&p.Scopes)
	case yaml.ScalarNode:
		return node.Decode(&p.Shorthand)
	default:
		return nil
	}
}

// Workflow is a single .yml file under .github/workflows.
type Workflow struct {
	// Path is repo-relative, so guard output is copy-pasteable.
	Path        string
	On          On          `yaml:"on"`
	Permissions Permissions `yaml:"permissions"`
	Concurrency Concurrency `yaml:"concurrency"`
	// Env is the workflow-level env every step of every job can read.
	Env  map[string]string `yaml:"env"`
	Jobs map[string]Job    `yaml:"jobs"`
}

// WorkflowDir is where GitHub requires workflows to live.
const WorkflowDir = ".github/workflows"

// Load reads one workflow file.
func Load(repoRoot, relPath string) (*Workflow, error) {
	raw, err := os.ReadFile(filepath.Join(repoRoot, relPath))
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", relPath, err)
	}

	workflow := &Workflow{Path: relPath}
	if err := yaml.Unmarshal(raw, workflow); err != nil {
		return nil, fmt.Errorf("parse %s: %w", relPath, err)
	}

	return workflow, nil
}

// LoadAll reads every workflow in the repository, sorted by path so guard
// output is stable between runs.
func LoadAll(repoRoot string) ([]*Workflow, error) {
	entries, err := os.ReadDir(filepath.Join(repoRoot, WorkflowDir))
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", WorkflowDir, err)
	}

	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		if ext := filepath.Ext(entry.Name()); ext != ".yml" && ext != ".yaml" {
			continue
		}
		names = append(names, entry.Name())
	}
	sort.Strings(names)

	workflows := make([]*Workflow, 0, len(names))
	for _, name := range names {
		workflow, err := Load(repoRoot, filepath.ToSlash(filepath.Join(WorkflowDir, name)))
		if err != nil {
			return nil, err
		}
		workflows = append(workflows, workflow)
	}

	return workflows, nil
}

// JobNames returns the job keys in sorted order. Ranging a map directly would
// make guard output reorder itself between runs for no reason.
func (w *Workflow) JobNames() []string {
	names := make([]string, 0, len(w.Jobs))
	for name := range w.Jobs {
		names = append(names, name)
	}
	sort.Strings(names)

	return names
}

// CheckoutStep is one actions/checkout invocation, paired with the workflow
// and job it belongs to so a guard can name where a problem is.
type CheckoutStep struct {
	Workflow string
	Job      string
	Step     Step
}

// CheckoutSteps finds every actions/checkout invocation in the workflow.
func (w *Workflow) CheckoutSteps() []CheckoutStep {
	var found []CheckoutStep
	for _, job := range w.JobNames() {
		steps := w.Jobs[job].Steps
		for i := range steps {
			if strings.HasPrefix(steps[i].Uses, "actions/checkout@") {
				found = append(found, CheckoutStep{Workflow: w.Path, Job: job, Step: steps[i]})
			}
		}
	}

	return found
}

// StringWith reads a `with:` value as a string. GitHub accepts unquoted
// scalars, so a value like `false` arrives as a bool and a version like 1.26
// as a float; both are rendered rather than dropped, because a guard that
// silently ignores a mistyped value enforces nothing.
func (s Step) StringWith(key string) (string, bool) {
	value, ok := s.With[key]
	if !ok {
		return "", false
	}

	switch typed := value.(type) {
	case string:
		return typed, true
	case nil:
		return "", true
	default:
		return fmt.Sprint(typed), true
	}
}

// Has reports whether the step declares the key at all, regardless of whether
// the value parses.
func (s Step) Has(key string) bool {
	_, ok := s.With[key]

	return ok
}

// BoolWith reads a `with:` value as a bool, accepting YAML's unquoted form and
// the quoted string form.
//
// `valid` is false for anything that is not recognizably true or false —
// including a typo like `flase`. Returning "present, and false" for a typo is
// how a guard silently passes: `sparse-checkout-cone-mode: flase` would have
// read as an explicit false and satisfied the cone-mode check, in a guard
// whose entire job is catching that class of mistake.
func (s Step) BoolWith(key string) (value bool, isValid bool) {
	raw, ok := s.With[key]
	if !ok {
		return false, false
	}

	switch typed := raw.(type) {
	case bool:
		return typed, true
	case string:
		switch {
		case strings.EqualFold(typed, "true"):
			return true, true
		case strings.EqualFold(typed, "false"):
			return false, true
		default:
			return false, false
		}
	default:
		return false, false
	}
}

// SparsePatterns splits a multi-line `sparse-checkout` value into its
// patterns, dropping blank lines.
func (s Step) SparsePatterns() []string {
	raw, ok := s.StringWith("sparse-checkout")
	if !ok {
		return nil
	}

	var patterns []string
	for line := range strings.SplitSeq(raw, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			patterns = append(patterns, trimmed)
		}
	}

	return patterns
}

// RepoRoot walks up from dir until it finds the directory holding go.work,
// so a guard can be run from anywhere in the tree.
func RepoRoot(dir string) (string, error) {
	current, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}

	for {
		if _, err := os.Stat(filepath.Join(current, "go.work")); err == nil {
			return current, nil
		}
		parent := filepath.Dir(current)
		if parent == current {
			return "", fmt.Errorf("no go.work found above %s", dir)
		}
		current = parent
	}
}
