package packagesuites

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
)

// silentRegister names the integration files that may skip every test in the job, with the reason.
const silentRegister = "package-suites.silent"

// readSilent is the register's files. A file that no longer exists is refused.
func readSilent(root string) ([]string, error) {
	source, err := readOptional(root, silentRegister)
	if err != nil {
		return nil, err
	}
	entries, errs := parseReasoned(source, ".github/"+silentRegister, "<test file>  # why it skips in CI")
	files := make([]string, 0, len(entries))
	for _, entry := range entries {
		if _, err := os.Stat(filepath.Join(root, entry.subject)); err != nil {
			errs = append(errs, fmt.Sprintf("::error file=.github/%s::'%s' does not exist. Delete the line, or fix the path.", silentRegister, entry.subject))
		}
		files = append(files, entry.subject)
	}
	if len(errs) > 0 {
		return nil, refuse(errs...)
	}
	return files, nil
}

// vitestReport is the part of vitest's JSON report the proof reads.
type vitestReport struct {
	TestResults []vitestFile `json:"testResults"`
}

// vitestFile is one test file of the report.
type vitestFile struct {
	Name             string `json:"name"`
	AssertionResults []struct {
		Status string `json:"status"`
	} `json:"assertionResults"`
}

// passed is whether at least one test of the file passed.
func (f *vitestFile) passed() bool {
	for _, assertion := range f.AssertionResults {
		if assertion.Status == "passed" {
			return true
		}
	}
	return false
}

// SilentFiles is the files of a vitest JSON report that passed no test, relative to root.
func SilentFiles(raw []byte, root string) ([]string, error) {
	var report vitestReport
	if err := json.Unmarshal(raw, &report); err != nil {
		return nil, fmt.Errorf("read the vitest report: %w", err)
	}
	if len(report.TestResults) == 0 {
		return nil, errors.New("the vitest report names no test file")
	}
	var silent []string
	for i := range report.TestResults {
		if report.TestResults[i].passed() {
			continue
		}
		file, err := filepath.Rel(root, report.TestResults[i].Name)
		if err != nil {
			return nil, err
		}
		silent = append(silent, filepath.ToSlash(file))
	}
	return silent, nil
}

var (
	terminalColour = regexp.MustCompile("\x1b\\[[0-9;]*m")
	// skippedFile is vitest's own line for a file whose every test was skipped, with the project
	// name before the path when the config has several.
	skippedFile = regexp.MustCompile(`(?m)^\s*↓\s+(?:\S+\s+)?(\S+\.integration\.test\.tsx?) \(`)
)

// SkippedInOutput is the integration files of the package at dir whose every test a suite's
// output says was skipped. Nx replays the output of a cached run, so it proves that run too.
func SkippedInOutput(output []byte, dir string) []string {
	var files []string
	for _, line := range skippedFile.FindAllSubmatch(terminalColour.ReplaceAll(output, nil), -1) {
		files = append(files, path.Join(dir, string(line[1])))
	}
	return files
}

// Unjudged is one annotation per integration script the job runs that no single report covers:
// pnpm adds the report's arguments to the last command, so any earlier one goes unread.
func Unjudged(discovered []Package, excluded map[string]string, bodyOf func(*Package, string) string) []string {
	var lines []string
	for i := range discovered {
		pkg := &discovered[i]
		if _, out := excluded[pkg.Name]; out {
			continue
		}
		for _, script := range pkg.Scripts {
			body := bodyOf(pkg, script)
			if _, last := VitestArgsFor(body, nil, ""); LaneOf(script) == laneIntegration && (!last || len(vitestCommandsOf(body)) != 1) {
				lines = append(lines, fmt.Sprintf("::error file=%s/package.json::'%s' is not one 'vitest run' at the end of the script, so its files cannot be asked for a passed test. Move each other run to its own %s:<name> script.", pkg.Dir, script, integrationScript))
			}
		}
	}
	return lines
}

// proof judges each suite of a shard: an integration script by the JSON report it is asked for,
// a unit one by its output. A suite that skips every test reports a pass, so without it a lane
// whose datastore is missing stays green.
type proof struct {
	root, dir string
	silent    []string
	outputs   sync.Map
}

// watch is where a job writes when its output is judged: to out, or to terminal without one.
func (p *proof) watch(job *Job, out, terminal io.Writer) io.Writer {
	if p == nil || LaneOf(job.Script) != laneShared {
		return out
	}
	if out == nil {
		out = terminal
	}
	seen := &bytes.Buffer{}
	p.outputs.Store(job, seen)
	return io.MultiWriter(out, seen)
}

// newProof is nil unless the job asks for it: off CI the datastores may be absent on purpose.
func newProof(plan *Plan, env Env) (*proof, error) {
	if env.RequirePasses == "" || env.VitestArgs != "" {
		return nil, nil
	}
	dir, err := os.MkdirTemp("", "package-suites-proof")
	if err != nil {
		return nil, err
	}
	return &proof{root: plan.Root, dir: dir, silent: plan.Silent}, nil
}

func (p *proof) reportOf(job *Job) string {
	return filepath.Join(p.dir, ReportFileName(job.Pkg().Name, job.Script, job.Unit.Part))
}

// args is what an integration script's vitest is asked for besides its own arguments. Naming a
// reporter replaces vitest's own list, so the annotations on the diff are named again.
func (p *proof) args(job *Job) []string {
	if p == nil || LaneOf(job.Script) != laneIntegration {
		return nil
	}
	args, _ := VitestArgsFor(ManifestScript(p.root, job.Pkg(), job.Script), []string{"--reporter=github-actions"}, p.reportOf(job))
	return args
}

// silentOf is the files of a finished job that passed no test.
func (p *proof) silentOf(job *Job) ([]string, error) {
	if output, watched := p.outputs.LoadAndDelete(job); watched {
		return SkippedInOutput(output.(*bytes.Buffer).Bytes(), job.Pkg().Dir), nil
	}
	if len(p.args(job)) == 0 {
		return nil, nil
	}
	raw, err := os.ReadFile(p.reportOf(job))
	if err != nil {
		return nil, fmt.Errorf("left no test report: %w", err)
	}
	return SilentFiles(raw, p.root)
}

// judge is the exit code of a job that ended with code: 1 when one of its files proved nothing.
func (p *proof) judge(job *Job, code int, say func(line string)) int {
	if p == nil || code != 0 {
		return code
	}
	files, err := p.silentOf(job)
	if err != nil {
		say(fmt.Sprintf("::error::%s %s: %v", job.Pkg().Name, job.Script, err))
		return 1
	}
	for _, file := range files {
		if !slices.Contains(p.silent, file) {
			say(fmt.Sprintf("::error file=%s::every test of this file was skipped, so it proved nothing. Give it what it needs, or name it in .github/%s with the reason.", file, silentRegister))
			code = 1
		}
	}
	return code
}

func (p *proof) close() {
	if p != nil {
		_ = os.RemoveAll(p.dir)
	}
}
