package packagesuites

import (
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
)

// Spawn starts pnpm with args and extra environment, writing to out, or to the terminal when
// out is nil; the returned wait settles with the exit code.
type Spawn func(args, env []string, out io.Writer) (wait func() int, err error)

// Execution is what Execute needs beyond the plan.
type Execution struct {
	Env    Env
	Spawn  Spawn
	Cores  int
	Out    io.Writer
	ErrOut io.Writer
	// Runner, when set, is used instead of a new one, so a signal handler can flush it.
	Runner *Runner
}

// Assigned is the units of this shard and the wall time the split expects of them.
func (p *Plan) Assigned(index int) ([]*Unit, float64) {
	if index < 1 || index > len(p.Groups) {
		return nil, 0
	}
	return p.Groups[index-1], p.Walls[index-1]
}

// ShardLine is the line naming what one shard runs.
func (p *Plan) ShardLine(index int) string {
	assigned, expected := p.Assigned(index)
	var parts []string
	for _, unit := range assigned {
		if unit.Part != nil {
			parts = append(parts, unit.Name)
		}
	}
	partList := ""
	if len(parts) > 0 {
		partList = ", parts " + strings.Join(parts, ", ")
	}
	return fmt.Sprintf("Shard %d/%d: %d of %d packages%s, about %ds of suites.",
		index, p.Shard.Total, len(assigned)-len(parts), len(p.Reached), partList, int64(math.Floor(expected+0.5)))
}

// Execute runs this shard's suites and returns the exit code.
func Execute(plan *Plan, ex Execution) int {
	assigned, _ := plan.Assigned(plan.Shard.Index)
	fmt.Fprintln(ex.Out, plan.ShardLine(plan.Shard.Index))
	packages := make([]*Package, len(assigned))
	for i, unit := range assigned {
		packages[i] = unit.Pkg
	}
	for _, line := range ExclusionNotices(packages, plan.Excluded) {
		fmt.Fprintln(ex.Out, line)
	}
	fmt.Fprintf(ex.Out, "Running up to %d suite(s) at once.\n", plan.Concurrency)
	runner := ex.Runner
	if runner == nil {
		runner = NewRunner(plan, ex.Out)
	}
	proof, err := newProof(plan, ex.Env)
	if err != nil {
		fmt.Fprintf(ex.ErrOut, "::error::could not make a folder for the test reports: %v\n", err)
		return 1
	}
	defer proof.close()
	runner.Start = plan.starter(ex, proof)
	isHeavy := func(job *Job) bool { return plan.WeightOf(job.Unit) >= HeavySeconds }
	hunt := plan.hunt(ex.Env)
	jobs := JobsFor(HeaviestFirst(assigned, plan.WeightOf), plan.Excluded)
	statuses := RunJobs(jobs, Limits{Concurrency: plan.Concurrency, IsHeavy: isHeavy}, func(job *Job) int {
		if _, ok := hunt(job); ok {
			return proof.judge(job, runner.Run(job), runner.Log)
		}
		runner.Log(fmt.Sprintf("not a vitest script, not run in the flaky-test hunt: %s %s", job.Pkg().Name, job.Script))
		return 0
	})
	return report(plan, statuses, ex)
}

// NewRunner is the runner a plan's shard uses: live when it runs one suite at a time.
func NewRunner(plan *Plan, out io.Writer) *Runner {
	return &Runner{Live: plan.Concurrency == 1, Out: out, Now: timeNow}
}

// hunt is a job's extra vitest arguments in the nightly flaky-test hunt, none outside it, and
// false for a script the hunt cannot pass them to.
func (p *Plan) hunt(env Env) func(*Job) ([]string, bool) {
	extra := strings.Fields(env.VitestArgs)
	return func(job *Job) ([]string, bool) {
		if len(extra) == 0 {
			return nil, true
		}
		reportFile := ""
		if env.ReportDir != "" {
			dir, _ := filepath.Abs(env.ReportDir)
			reportFile = filepath.Join(dir, ReportFileName(job.Pkg().Name, job.Script, job.Unit.Part))
		}
		return VitestArgsFor(ManifestScript(p.Root, job.Pkg(), job.Script), extra, reportFile)
	}
}

// starter runs a job's command. The hunt skips Nx, whose cache would replay a result instead of
// rerunning under the seed. A heavy unit suite gets every core (WorkerEnvFor).
func (p *Plan) starter(ex Execution, proof *proof) Starter {
	hunt := p.hunt(ex.Env)
	return func(job *Job, out io.Writer) (func() int, error) {
		args := CommandFor(job)
		if extra, _ := hunt(job); len(extra) > 0 {
			args = append(append([]string{"--filter", job.Pkg().Name, "run", job.Script}, PartArgs(job.Unit.Part)...), extra...)
		}
		args = append(args, proof.args(job)...)
		return ex.Spawn(args, WorkerEnvFor(job, p.WeightOf(job.Unit) >= HeavySeconds, ex.Cores), proof.watch(job, out, ex.Out))
	}
}

func report(plan *Plan, statuses map[*Job]int, ex Execution) int {
	assigned, _ := plan.Assigned(plan.Shard.Index)
	outcomes := make([]Outcome, len(assigned))
	for i, unit := range assigned {
		outcomes[i] = unitOutcome(plan, unit, statuses)
	}
	for _, line := range FailureAnnotations(outcomes) {
		fmt.Fprintln(ex.Out, line)
	}
	summary := Summarize(outcomes)
	fmt.Fprintln(ex.Out, strings.Join(summary, "\n"))
	status := 0
	if err := appendSummary(ex.Env.StepSummary, summary); err != nil {
		fmt.Fprintf(ex.ErrOut, "::error::could not write the step summary: %v\n", err)
		status = 1
	}
	if failed := count(outcomes, "failed"); failed > 0 {
		fmt.Fprintf(ex.ErrOut, "::error::%d package suite(s) failed and are not registered.\n", failed)
		return 1
	}
	fmt.Fprintf(ex.Out, "All %d package suites passed.\n", count(outcomes, "passed"))
	return status
}

func unitOutcome(plan *Plan, unit *Unit, statuses map[*Job]int) Outcome {
	statusOf := func(script string) int {
		for job, status := range statuses {
			if job.Unit == unit && job.Script == script {
				return status
			}
		}
		return 1
	}
	outcome := OutcomeOf(Package{Name: unit.Pkg.Name, Scripts: unit.Scripts}, plan.Excluded, statusOf)
	if outcome.FailedScript != "" && unit.Part != nil {
		outcome.FailedScript = strings.Join(append([]string{outcome.FailedScript}, PartArgs(unit.Part)...), " ")
	}
	return outcome
}

// appendSummary adds the summary to GITHUB_STEP_SUMMARY when the job sets one.
func appendSummary(path string, summary []string) error {
	if path == "" {
		return nil
	}
	lines := append(append([]string{}, summary...), "", "Refresh the shard weights with `go run ./cmd/suiteweights`.")
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644) //nolint:gosec // G302,G304: the runner's step summary
	if err != nil {
		return err
	}
	_, err = file.WriteString(strings.Join(lines, "\n") + "\n")
	return errors.Join(err, file.Close())
}

// PrintPlan prints every shard's line and its units heaviest first, running nothing.
func PrintPlan(plan *Plan, out io.Writer) {
	for index := 1; index <= plan.Shard.Total; index++ {
		fmt.Fprintln(out, plan.ShardLine(index))
		assigned, _ := plan.Assigned(index)
		for _, unit := range HeaviestFirst(assigned, plan.WeightOf) {
			fmt.Fprintf(out, "  %s (%.3fs)\n", unit.Name, plan.WeightOf(unit))
		}
	}
}
