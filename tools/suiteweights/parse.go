// Package suiteweights refreshes .github/package-suites.weights, the measured
// seconds cmd/packagesuites splits the package-suites shards by, from the
// job logs of recent green runs on main.
// Spec: specs/ci/package-suites-weights.feature
package suiteweights

import (
	"regexp"
	"strconv"
	"strings"
)

// Measurement is one package script as one package-suites job ran it.
type Measurement struct {
	Package string
	Script  string
	Seconds float64
	// Cached is true when Nx replayed the result instead of running the
	// suite, so the seconds say nothing about what the suite costs.
	Cached bool
	// Part is "<index>/<total>" for one part of a script the split register
	// divides, empty for a whole script.
	Part string
}

// header is the group cmd/packagesuites prints when a script ends:
// `<package> (<dir>) — pnpm run <script> [--shard=<i>/<n>] (<seconds>s)`. A script cut
// short by cancellation prints `(unfinished)` instead and is not a measurement.
var header = regexp.MustCompile(`##\[group\](\S+) \([^)]*\) — pnpm run (\S+)(?: --shard=(\d+/\d+))? \((\d+)s\)\s*$`)

var ansi = regexp.MustCompile(`\x1b\[[0-9;]*m`)

const cacheReplay = "read the output from the cache"

// ParseJobLog reads every measured script out of one package-suites job log.
func ParseJobLog(log string) []Measurement {
	var found []Measurement
	for _, raw := range strings.Split(log, "\n") {
		line := ansi.ReplaceAllString(raw, "")
		if match := header.FindStringSubmatch(line); match != nil {
			seconds, _ := strconv.ParseFloat(match[4], 64)
			found = append(found, Measurement{Package: match[1], Script: match[2], Seconds: seconds, Part: match[3]})
			continue
		}
		// A part always runs uncached; a replay named in its output is a build one of its tests started.
		if last := len(found) - 1; last >= 0 && found[last].Part == "" && strings.Contains(line, cacheReplay) {
			found[last].Cached = true
		}
	}
	return found
}

// Script is one package script, as the split register names it.
type Script struct{ Package, Script string }

// ScriptPart is one part of a split script, "<index>/<total>".
type ScriptPart struct {
	Script
	Part string
}

// ParseSplits reads the scripts the split register divides: `<package>  <script>  <parts>`
// per line, `#` comments ignored. Any other line is skipped; cmd/packagesuites refuses it.
func ParseSplits(source string) []Script {
	var scripts []Script
	for _, raw := range strings.Split(source, "\n") {
		line, _, _ := strings.Cut(raw, "#")
		if fields := strings.Fields(line); len(fields) == 3 {
			scripts = append(scripts, Script{Package: fields[0], Script: fields[1]})
		}
	}
	return scripts
}
