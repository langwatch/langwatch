package cell

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/langwatch/langwatch/tools/upgradelab/generate"
	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

// evaluatorsTask names the stores of an evaluators run, beside a cell of the same seed.
const evaluatorsTask = "evaluators"

// evaluatorRun is one `upgradelab evaluators`: the old release judges both samples of every case, then head does.
type evaluatorRun struct {
	*run
	cases         []seed.EvaluatorCase
	services      evaluatorServices
	product       *evaluatorProduct
	before, after EvaluatorFacts
}

// EvaluatorsCommand parses `upgradelab evaluators`, runs it and prints one line per type and per verdict.
func EvaluatorsCommand(ctx context.Context, args []string, stdout io.Writer) (int, error) {
	options, cases, err := evaluatorOptions(ctx, args)
	if errors.Is(err, flag.ErrHelp) {
		return 0, nil
	} else if err != nil {
		return 2, err
	}
	options.Stdout = stdout
	cell, err := prepare(options)
	if err != nil {
		return 2, err
	}
	defer cell.teardown()
	run := &evaluatorRun{run: cell, cases: cases}
	defer run.services.close()
	cell.runSteps(ctx, run.steps())
	if err := cell.write(); err != nil {
		return 2, err
	}
	if cell.report.Error != "" {
		return 2, errors.New(cell.report.Error)
	}
	return printEvaluators(stdout, cell.report), nil
}

func evaluatorOptions(ctx context.Context, args []string) (Options, []seed.EvaluatorCase, error) {
	var options Options
	flags := cellFlags("evaluators", &options)
	only := flags.String("only", "", "judge only these evaluator types, comma separated (default: every type)")
	for name, value := range map[string]string{"deployment": "self-hosted-free", "shots": "false", "after-ready": "0s", "ready-within": "15m"} {
		if err := flags.Set(name, value); err != nil {
			return options, nil, err
		}
	}
	if err := flags.Parse(args); err != nil {
		return options, nil, err
	}
	cases, err := pickCases(*only)
	if err != nil {
		return options, nil, err
	}
	options.TaskDrill = evaluatorsTask
	if options, err = withDefaults(options); err != nil {
		return options, nil, err
	}
	options, err = withHavenServers(ctx, options)
	return options, cases, err
}

func pickCases(only string) ([]seed.EvaluatorCase, error) {
	cases, err := seed.EvaluatorCases()
	if err != nil || only == "" {
		return cases, err
	}
	wanted := strings.Split(only, ",")
	picked := slices.DeleteFunc(cases, func(each seed.EvaluatorCase) bool { return !slices.Contains(wanted, each.Type) })
	if len(picked) != len(wanted) {
		return nil, fmt.Errorf("-only names %d types, evaluators.json knows %d of them", len(wanted), len(picked))
	}
	return picked, nil
}

func (run *evaluatorRun) steps() []step {
	return []step{
		{"build", run.build}, {"stores", run.freshStores}, {"old-services", run.startOldServices},
		{"from-schema", run.appsFromSchema}, {"from-up", run.appsFromUp},
		{"account", run.account}, {"save", run.save}, {"judge-before", run.judgeBefore},
		{"new-services", run.replaceServices}, {"switch", run.switchToHead}, {"ready", run.awaitReady}, {"settle", run.settle},
		{"moved", run.checkMoved}, {"judge-after", run.judgeAfter}, {"compare", run.compare},
	}
}

// account signs the seed account in on the old release, with an organization, a project and a key of its own.
func (run *evaluatorRun) account(ctx context.Context) error {
	if err := psqlFile(ctx, run.stores.psqlURL(), generate.AccountSQL(run.options.Seed)); err != nil {
		return fmt.Errorf("seed account: %w", err)
	}
	email, password := generate.SeedAccount(run.options.Seed)
	run.seeder = seed.NewSeeder(seed.ProductInput{AppURL: run.url(), Email: email, Password: password, Label: evaluatorsTask})
	run.seeder.PlainWire = true
	if err := run.seeder.Onboard(ctx); err != nil {
		return err
	}
	run.product = &evaluatorProduct{seeder: run.seeder, url: run.url(), stores: run.stores, saved: map[string]*savedCase{}}
	return nil
}

func (run *evaluatorRun) save(ctx context.Context) error {
	if err := run.product.provideModels(ctx, run.services.simURL()); err != nil {
		return err
	}
	if err := run.product.readGuardrails(ctx); err != nil {
		return err
	}
	var refused error // every type that did not save, so one run names them all
	for index := range run.cases {
		if err := run.product.saveCase(ctx, &run.cases[index]); err != nil {
			refused = errors.Join(refused, fmt.Errorf("%s: %w", run.cases[index].Type, err))
		}
	}
	if refused != nil {
		return refused // the switched-off ones use the first saved evaluator
	}
	return run.product.saveSwitchedOff(ctx, &run.cases[0])
}

func (run *evaluatorRun) judgeBefore(ctx context.Context) (err error) {
	run.before, err = run.judge(ctx, "before")
	return errors.Join(err, run.keep("before", run.before))
}

func (run *evaluatorRun) judgeAfter(ctx context.Context) (err error) {
	run.after, err = run.judge(ctx, "after")
	return errors.Join(err, run.keep("after", run.after))
}

// judge has the release that runs judge every case, and notes the online samples it had to be sent twice.
func (run *evaluatorRun) judge(ctx context.Context, when string) (EvaluatorFacts, error) {
	run.product.resent = 0
	facts, err := run.product.judge(ctx, run.cases)
	if resent := run.product.resent; resent > 0 {
		run.report.Notes = append(run.report.Notes, fmt.Sprintf("%s the upgrade: %d online samples were sent again, no result had come within %s", when, resent, resendAfter))
	}
	return facts, err
}

// evaluatorSteps are the upgrade's own steps this run seeds: they must have finished before head judges.
var evaluatorSteps = []string{"evaluator:move-to-engines", "monitor:move-to-queries"}

func (run *evaluatorRun) checkMoved(ctx context.Context) error {
	rows, err := Ledger(ctx, run.stores)
	if err != nil {
		return err
	}
	data, _ := json.MarshalIndent(rows, "", "  ")
	_ = os.WriteFile(filepath.Join(run.options.RunDir, "ledger.json"), data, 0o600)
	return unfinishedStep(rows)
}

// unfinishedStep refuses a ledger in which one of evaluatorSteps is missing or not done.
func unfinishedStep(rows []LedgerRow) error {
	for _, id := range evaluatorSteps {
		index := slices.IndexFunc(rows, func(row LedgerRow) bool { return row.ID == id })
		if index < 0 || rows[index].Status != "done" {
			return fmt.Errorf("the upgrade did not finish %s: comparing now would judge the old rows", id)
		}
	}
	return nil
}

func (run *evaluatorRun) compare(context.Context) error {
	run.report.Evaluators = CompareEvaluators(run.cases, run.before, run.after)
	run.report.Verdicts = append(run.report.Verdicts, evaluatorVerdicts(run.cases, run.report.Evaluators, evaluatorReleases{run.before, run.after, run.services.recorder.Calls()})...)
	return nil
}

// evaluatorLine is one judgment in evaluators-before.json and evaluators-after.json.
type evaluatorLine struct {
	EvaluatorKey
	EvaluatorOutcome
}

// keep writes one release's judgments, switches and saved evaluators to the run directory.
func (run *evaluatorRun) keep(name string, facts EvaluatorFacts) error {
	lines := []evaluatorLine{}
	for index := range run.cases {
		lines = append(lines, facts.lines(run.cases[index].Type)...)
	}
	data, err := json.MarshalIndent(map[string]any{"outcomes": lines, "switches": facts.Switches, "saved": facts.Saved}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(run.options.RunDir, "evaluators-"+name+".json"), data, 0o600)
}

func (facts EvaluatorFacts) lines(evaluatorType string) []evaluatorLine {
	var lines []evaluatorLine
	for _, place := range seed.EvaluatorPlaces {
		for _, sample := range seed.EvaluatorSamples {
			key := EvaluatorKey{evaluatorType, place, sample}
			if outcome, ok := facts.Outcomes[key]; ok {
				lines = append(lines, evaluatorLine{key, outcome})
			}
		}
	}
	return lines
}

func printEvaluators(stdout io.Writer, report *Report) int {
	for _, each := range report.Evaluators {
		fmt.Fprintf(stdout, "%-40s %s: %s\n", each.Type, each.State, each.Detail)
	}
	code := 0
	for _, each := range report.Verdicts {
		fmt.Fprintf(stdout, "%s %s: %s\n", each.ID, each.Result, each.Detail)
		if each.Result != "pass" {
			code = 1
		}
	}
	return code
}
