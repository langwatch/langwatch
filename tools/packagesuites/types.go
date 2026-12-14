// Package packagesuites runs every workspace package's own test suites, discovered from
// pnpm's workspace membership, split over CI shards by measured wall time.
// Spec: specs/ci/package-suite-integration-lane.feature, specs/ci/browser-test-lane.feature
package packagesuites

import (
	"errors"
	"strings"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// Package is a workspace package that declares at least one suite script.
type Package struct {
	Name string
	Dir  string
	// Scripts are the scripts the gate runs, in order.
	Scripts []string
}

// Part is one of the parts a split script runs in, 1-based: vitest's --shard=<index>/<total>.
type Part struct{ Index, Total int }

// Unit is what the balancer places: a package's unsplit scripts together, or one split script's part.
type Unit struct {
	Name    string
	Pkg     *Package
	Scripts []string
	Part    *Part
}

// Job is one script of one unit: what the pool schedules.
type Job struct {
	Unit   *Unit
	Script string
}

// Pkg is the package the job's script belongs to.
func (j *Job) Pkg() *Package { return j.Unit.Pkg }

// Outcome is a unit's single verdict.
type Outcome struct {
	Name string
	// Kind is passed, failed or skipped.
	Kind         string
	FailedScript string
	Reason       string
}

// Failure is a refusal to run: its lines go to stderr and the command exits 1.
type Failure struct{ Lines []string }

func (f *Failure) Error() string { return strings.Join(f.Lines, "\n") }

func refuse(lines ...string) error { return &Failure{Lines: lines} }

// FailureLines are the lines to print for err, an ::error:: annotation when it is not a Failure.
func FailureLines(err error) []string {
	var failure *Failure
	if errors.As(err, &failure) {
		return failure.Lines
	}
	return []string{"::error::" + err.Error()}
}

// compareNames orders names the way JavaScript's localeCompare does (Unicode root collation).
func compareNames(a, b string) int {
	return collate.New(language.Und).CompareString(a, b)
}
