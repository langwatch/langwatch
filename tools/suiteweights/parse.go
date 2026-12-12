// Package suiteweights refreshes .github/package-suites.weights, the measured
// seconds run-package-suites.ts splits the package-suites shards by, from the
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

// header is the group run-package-suites.ts prints when a script ends:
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
		if len(found) > 0 && strings.Contains(line, cacheReplay) {
			found[len(found)-1].Cached = true
		}
	}
	return found
}

// Script is one package script, as the split register names it.
type Script struct{ Package, Script string }

// ParseSplits reads the scripts the split register divides: `<package>  <script>  <parts>`
// per line, `#` comments ignored. Any other line is skipped; run-package-suites.ts refuses it.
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
