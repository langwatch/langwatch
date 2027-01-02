package packagesuites

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// Env is the job environment the runner reads.
type Env struct {
	Shard, Only, Concurrency, FirstShardSeconds string
	// VitestArgs and ReportDir are set by the nightly flaky-test hunt only.
	VitestArgs, ReportDir string
	// RequirePasses is set where every datastore is up: an integration file that skips fails.
	RequirePasses string
	StepSummary   string
}

// EnvFromProcess reads Env from the PACKAGE_SUITES_* variables and GITHUB_STEP_SUMMARY.
func EnvFromProcess() Env {
	return Env{
		Shard: os.Getenv("PACKAGE_SUITES_SHARD"), Only: os.Getenv("PACKAGE_SUITES_ONLY"),
		Concurrency:       os.Getenv("PACKAGE_SUITES_CONCURRENCY"),
		FirstShardSeconds: os.Getenv("PACKAGE_SUITES_FIRST_SHARD_SECONDS"),
		VitestArgs:        os.Getenv("PACKAGE_SUITES_VITEST_ARGS"), ReportDir: os.Getenv("PACKAGE_SUITES_REPORT_DIR"),
		RequirePasses: os.Getenv("PACKAGE_SUITES_REQUIRE_PASSES"),
		StepSummary:   os.Getenv("GITHUB_STEP_SUMMARY"),
	}
}

// Plan is every shard's split, which each shard computes alike.
type Plan struct {
	Root        string
	Excluded    map[string]string
	Silent      []string
	Reached     []*Package
	Shard       Shard
	Concurrency int
	WeightOf    func(*Unit) float64
	// Units are what the split places, and FirstShardSeconds what shard 1 starts with.
	Units             []*Unit
	FirstShardSeconds float64
	Groups            [][]*Unit
	Walls             []float64
}

// Inputs are what Prepare reads besides the files under Root.
type Inputs struct {
	Root         string
	Env          Env
	ListProjects func() ([]PnpmProject, error)
	// Out receives the notices printed while preparing.
	Out io.Writer
}

// Prepare reads the registers and the environment and splits the reached units over the shards.
// A Failure names what is wrong; the command prints its lines and exits 1.
func Prepare(in Inputs) (*Plan, error) {
	discovered, excluded, err := discoverWorkspace(in)
	if err != nil {
		return nil, err
	}
	silent, err := readSilent(in.Root)
	if err != nil {
		return nil, err
	}
	shard, only, err := parseScope(in.Env)
	if err != nil {
		return nil, err
	}
	splits, err := readSplits(in.Root, discovered)
	if err != nil {
		return nil, err
	}
	reached := narrow(discovered, only)
	if only != nil {
		fmt.Fprintf(in.Out, "Affected by this change: %d of %d.\n", len(reached), len(discovered))
	}
	weights, err := readWeights(in.Root, discovered, in.Out)
	if err != nil {
		return nil, err
	}
	return balance(in, &Plan{Root: in.Root, Excluded: excluded, Silent: silent, Reached: reached, Shard: shard, WeightOf: UnitWeigher(weights, excluded)}, splits)
}

func balance(in Inputs, plan *Plan, splits []Split) (*Plan, error) {
	concurrency, err := ParseConcurrency(in.Env.Concurrency)
	if err != nil {
		return nil, refuse("::error::" + err.Error())
	}
	firstShardSeconds, err := ParseFirstShardSeconds(in.Env.FirstShardSeconds)
	if err != nil {
		return nil, refuse("::error::" + err.Error())
	}
	plan.Concurrency = concurrency
	plan.FirstShardSeconds = firstShardSeconds
	plan.Units = UnitsFor(plan.Reached, splits, plan.Excluded)
	plan.Groups, plan.Walls = BalanceByWallTime(plan.Units, plan.WeightOf, Sharding{Concurrency: concurrency, Total: plan.Shard.Total, FirstShardSeconds: firstShardSeconds})
	return plan, nil
}

func readRegister(root string) ([]RegisterEntry, error) {
	path := filepath.Join(root, ".github", "package-suites.excluded")
	source, err := os.ReadFile(path)
	if err != nil {
		return nil, refuse("::error::excluded register is missing: " + path)
	}
	entries, errs := ParseRegister(string(source), ".github/package-suites.excluded")
	if len(errs) > 0 {
		return nil, refuse(errs...)
	}
	return entries, nil
}

// discoverWorkspace is the packages with the scripts this gate runs, and the ones it runs
// nothing of. It refuses a workspace holding an integration file no script collects.
func discoverWorkspace(in Inputs) ([]Package, map[string]string, error) {
	entries, err := readRegister(in.Root)
	if err != nil {
		return nil, nil, err
	}
	projects, err := in.ListProjects()
	if err != nil {
		return nil, nil, refuse("::error::pnpm list returned nothing. The workspace could not be enumerated, so this job cannot know what it is meant to run.")
	}
	discovered, err := Discover(projects, in.Root)
	if err != nil {
		return nil, nil, err
	}
	if len(discovered) == 0 {
		return nil, nil, refuse("::error::No workspace package declares a suite script. That is not a state this repository has ever been in, so treat it as a broken discovery step rather than as good news.")
	}
	var lines []string
	for _, name := range StaleEntries(entries, discovered) {
		lines = append(lines, fmt.Sprintf("::error::'%s' is registered but no workspace package by that name declares that test script. Delete the line, or fix the name if it was renamed.", name))
	}
	unrun, err := Unrun(projects, in.Root)
	if err != nil {
		return nil, nil, err
	}
	lines = append(lines, unrunLines(unrun)...)
	stopping, err := SharedMergeStops(in.Root)
	if err != nil {
		return nil, nil, err
	}
	lines = append(lines, mergeStopLines(stopping)...)
	lines = append(lines, UnrunElsewhere(entries, discovered, in.Root)...)
	excluded := Exclude(discovered, entries)
	lines = append(lines, Unjudged(discovered, excluded, func(pkg *Package, script string) string { return ManifestScript(in.Root, pkg, script) })...)
	if len(lines) > 0 {
		return nil, nil, refuse(lines...)
	}
	return discovered, excluded, nil
}

func parseScope(env Env) (Shard, map[string]bool, error) {
	shard, err := ParseShard(env.Shard)
	if err != nil {
		return Shard{}, nil, refuse("::error::" + err.Error())
	}
	only, err := ParseOnly(env.Only)
	if err != nil {
		return Shard{}, nil, refuse("::error::" + err.Error())
	}
	return shard, only, nil
}

// readOptional is a register's content, empty when it does not exist; any other read
// error is a refusal, never a silently empty register.
func readOptional(root, name string) (string, error) {
	source, err := os.ReadFile(filepath.Join(root, ".github", name))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", refuse(fmt.Sprintf("::error file=.github/%s::cannot read it: %v", name, err))
	}
	return string(source), nil
}

func readSplits(root string, discovered []Package) ([]Split, error) {
	source, err := readOptional(root, "package-suites.split")
	if err != nil {
		return nil, err
	}
	splits, errs := ParseSplits(source, ".github/package-suites.split")
	if len(errs) > 0 {
		return nil, refuse(errs...)
	}
	var lines []string
	bodyOf := func(pkg *Package, script string) string { return ManifestScript(root, pkg, script) }
	for _, problem := range SplitProblems(splits, discovered, bodyOf) {
		lines = append(lines, "::error file=.github/package-suites.split::"+problem)
	}
	if len(lines) > 0 {
		return nil, refuse(lines...)
	}
	return splits, nil
}

// narrow keeps the reached packages, after the register checks, which must see every package.
func narrow(discovered []Package, only map[string]bool) []*Package {
	var reached []*Package
	for i := range discovered {
		if only == nil || only[discovered[i].Name] {
			reached = append(reached, &discovered[i])
		}
	}
	return reached
}

func readWeights(root string, discovered []Package, out io.Writer) (Weights, error) {
	source, err := readOptional(root, "package-suites.weights")
	if err != nil {
		return Weights{}, err
	}
	weights, errs := ParseWeights(source, ".github/package-suites.weights")
	if len(errs) > 0 {
		return Weights{}, refuse(errs...)
	}
	for _, name := range weights.Order {
		if findPackage(discovered, name) == nil {
			fmt.Fprintf(out, "::warning::'%s' has a weight but is not a workspace package.\n", name)
		}
	}
	return weights, nil
}
