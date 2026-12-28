package packagesuites

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

const (
	laneShared      = "shared"
	laneIntegration = "integration"
	laneBrowser     = "browser"

	integrationScript = "test:integration"
	browserScript     = "test:browser"
)

// LaneOf is a script's serial lane. Integration files share one datastore and browser files one
// Playwright browser cache, so each lane runs one suite at a time; every other script is shared.
func LaneOf(script string) string {
	switch {
	case script == integrationScript, strings.HasPrefix(script, integrationScript+":"):
		return laneIntegration
	case script == browserScript:
		return laneBrowser
	}
	return laneShared
}

// keepsLauncherWorkers are packages whose suites keep the launcher's two workers even alone on
// the shard: design-system's story tests time out under any CPU sharing.
var keepsLauncherWorkers = map[string]bool{"@langwatch/design-system": true}

// WorkerEnvFor is what a job adds to its environment: a heavy unit suite runs alone, so it
// takes every core. Integration and browser lanes keep their own counts.
func WorkerEnvFor(job *Job, heavy bool, cores int) []string {
	if heavy && cores > 2 && LaneOf(job.Script) == laneShared && !keepsLauncherWorkers[job.Pkg().Name] {
		return []string{"VITEST_MAX_WORKERS=" + strconv.Itoa(cores)}
	}
	return nil
}

// PartArgs is the vitest argument that runs one part of a split script.
func PartArgs(part *Part) []string {
	if part == nil {
		return nil
	}
	return []string{fmt.Sprintf("--shard=%d/%d", part.Index, part.Total)}
}

// cachedScripts are the scripts nx.json caches: they run through Nx, so an unchanged suite
// replays its pass.
var cachedScripts = map[string]bool{"test": true, "test:unit": true}

// CommandFor is the pnpm arguments that run a job; dependencies are built by an earlier step.
// A part never goes through Nx: its cache key does not know the --shard.
func CommandFor(job *Job) []string {
	if cachedScripts[job.Script] && job.Unit.Part == nil {
		return []string{"exec", "nx", "run-many", "--targets", job.Script, "--projects", job.Pkg().Name, "--excludeTaskDependencies", "--outputStyle=stream-without-prefixes"}
	}
	return append([]string{"--filter", job.Pkg().Name, "run", job.Script}, PartArgs(job.Unit.Part)...)
}

var scriptSeparator = regexp.MustCompile(`&&|;|\|\|`)

var endsInVitestRun = regexp.MustCompile(`^(?:[A-Z_][A-Z0-9_]*=\S*\s+)*vitest\s+run\b`)

// VitestArgsFor is a script's extra arguments in the flaky-test hunt, and false when its last
// command is not `vitest run`: pnpm appends arguments to a script's end. dev/docs/nightly-suite.md.
func VitestArgsFor(body string, extra []string, reportFile string) ([]string, bool) {
	commands := scriptSeparator.Split(body, -1)
	if !endsInVitestRun.MatchString(strings.TrimSpace(commands[len(commands)-1])) {
		return nil, false
	}
	args := append([]string{}, extra...)
	if reportFile != "" {
		args = append(args, "--reporter=default", "--reporter=json", "--outputFile.json="+reportFile)
	}
	return args, true
}

// ReportFileName names a suite's nightly JSON report after its package, script and part, so the
// report alone says what to rerun. `:` is not allowed in an artifact path, so it is written `~`.
func ReportFileName(pkg, script string, part *Part) string {
	shard := ""
	if part != nil {
		shard = fmt.Sprintf(".shard-%d-%d", part.Index, part.Total)
	}
	return encodeURIComponent(pkg) + "__" + strings.ReplaceAll(script, ":", "~") + shard + ".json"
}

// encodeURIComponent escapes like JavaScript's encodeURIComponent.
func encodeURIComponent(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if isUnreserved(c) {
			b.WriteByte(c)
			continue
		}
		fmt.Fprintf(&b, "%%%02X", c)
	}
	return b.String()
}

func isUnreserved(c byte) bool {
	switch {
	case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
		return true
	}
	return strings.IndexByte("-_.!~*'()", c) >= 0
}
