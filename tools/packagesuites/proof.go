package packagesuites

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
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
	TestResults []struct {
		Name             string `json:"name"`
		AssertionResults []struct {
			Status string `json:"status"`
		} `json:"assertionResults"`
	} `json:"testResults"`
}

// SilentFiles is the files of a vitest JSON report that passed no test, relative to root.
func SilentFiles(raw []byte, root string) ([]string, error) {
	var report vitestReport
	if err := json.Unmarshal(raw, &report); err != nil {
		return nil, fmt.Errorf("read the vitest report: %w", err)
	}
	var silent []string
	for _, result := range report.TestResults {
		passed := false
		for _, assertion := range result.AssertionResults {
			passed = passed || assertion.Status == "passed"
		}
		if !passed {
			file, err := filepath.Rel(root, result.Name)
			if err != nil {
				return nil, err
			}
			silent = append(silent, filepath.ToSlash(file))
		}
	}
	return silent, nil
}

// proof asks each integration suite of a shard for a JSON report and judges it. A suite that
// skips every test reports a pass, so without it a lane whose datastore is missing stays green.
type proof struct {
	root, dir string
	silent    []string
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

// judge is the exit code of a job that ended with code: 1 when one of its files proved nothing.
func (p *proof) judge(job *Job, code int, say func(line string)) int {
	if code != 0 || len(p.args(job)) == 0 {
		return code
	}
	raw, err := os.ReadFile(p.reportOf(job))
	if err != nil {
		say(fmt.Sprintf("::error::%s %s left no test report: %v", job.Pkg().Name, job.Script, err))
		return 1
	}
	files, err := SilentFiles(raw, p.root)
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
