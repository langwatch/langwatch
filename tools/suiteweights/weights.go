package suiteweights

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// Weigh turns the measurements of several runs into one weight per package:
// the median of each script's measured seconds, summed over the package's
// scripts. A measurement Nx replayed from its cache is used only when no run
// executed that script for real, so a cache hit never makes a suite look cheap.
// A package no sampled run executed at all keeps its weight from `previous`,
// the committed file, when it has one: its replays say nothing about its cost.
// A package with a script only ever replayed, even in the older runs Collect
// looked through, never weighs less than `previous` either: a pull request that
// changes it runs that script for real. Once any run executes it, its measured
// seconds count instead and the package's weight can drop.
func Weigh(runs [][]Measurement, previous map[string]float64) map[string]float64 {
	ran, replayed := byScript(runs)
	executed, partlyReplayed := map[string]bool{}, map[string]bool{}
	weights := map[string]float64{}
	for k, seconds := range ran {
		executed[k.pkg] = true
		weights[k.pkg] += median(seconds)
	}
	for k, seconds := range replayed {
		if _, ranForReal := ran[k]; !ranForReal {
			partlyReplayed[k.pkg] = true
			weights[k.pkg] += median(seconds)
		}
	}
	for pkg, seconds := range previous {
		measured, ok := weights[pkg]
		if ok && (!executed[pkg] || (partlyReplayed[pkg] && seconds > measured)) {
			weights[pkg] = seconds
		}
	}
	return weights
}

// ParseWeights reads a weights file: `<package>  <seconds>` per line, `#`
// comments and blank lines ignored. A line of any other shape is skipped; the
// file is only a fallback here, and cmd/packagesuites is what refuses it.
func ParseWeights(source string) map[string]float64 {
	weights := map[string]float64{}
	for _, raw := range strings.Split(source, "\n") {
		line, _, _ := strings.Cut(raw, "#")
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		if seconds, err := strconv.ParseFloat(fields[1], 64); err == nil && seconds > 0 {
			weights[fields[0]] = seconds
		}
	}
	return weights
}

type scriptKey struct{ pkg, script string }

// byScript groups every run's seconds by package script, the executed apart
// from the ones Nx replayed.
func byScript(runs [][]Measurement) (ran, replayed map[scriptKey][]float64) {
	ran, replayed = map[scriptKey][]float64{}, map[scriptKey][]float64{}
	for _, run := range runs {
		for _, m := range wholeScripts(run) {
			into := ran
			if m.Cached {
				into = replayed
			}
			k := scriptKey{m.Package, m.Script}
			into[k] = append(into[k], m.Seconds)
		}
	}
	return ran, replayed
}

// wholeScripts folds the parts of a split script into one measurement per run: its parts
// ran on different shards, and together they are what the script costs.
func wholeScripts(run []Measurement) []Measurement {
	var out []Measurement
	at := map[scriptKey]int{}
	for _, m := range run {
		k := scriptKey{m.Package, m.Script}
		i, seen := at[k]
		if m.Part == "" || !seen {
			at[k] = len(out)
			m.Part = ""
			out = append(out, m)
			continue
		}
		out[i].Seconds += m.Seconds
		out[i].Cached = out[i].Cached || m.Cached
	}
	return out
}

// ScriptWeights is the weight of each split script on its own, the median of its runs
// with its parts summed, so cmd/packagesuites can weigh each part a share of it.
func ScriptWeights(runs [][]Measurement, split []Script) map[Script]float64 {
	ran, replayed := byScript(runs)
	weights := map[Script]float64{}
	for _, s := range split {
		k := scriptKey{s.Package, s.Script}
		if seconds, ok := ran[k]; ok {
			weights[s] = median(seconds)
		} else if seconds, ok := replayed[k]; ok {
			weights[s] = median(seconds)
		}
	}
	return weights
}

// PartWeights is the weight of each part of a split script, the median of its runs: vitest
// divides the files by count, so parts can differ several times over. Only runs with the newest
// run's part count are read.
func PartWeights(runs [][]Measurement, split []Script) map[ScriptPart]float64 {
	parts := map[Script]string{}
	seconds := map[ScriptPart][]float64{}
	for _, m := range slices.Concat(runs...) {
		script := Script{Package: m.Package, Script: m.Script}
		if m.Part == "" || !slices.Contains(split, script) {
			continue
		}
		_, of, _ := strings.Cut(m.Part, "/")
		if parts[script] == "" {
			parts[script] = of
		}
		if parts[script] == of {
			key := ScriptPart{Script: script, Part: m.Part}
			seconds[key] = append(seconds[key], m.Seconds)
		}
	}
	weights := map[ScriptPart]float64{}
	for key, values := range seconds {
		weights[key] = median(values)
	}
	return weights
}

func median(values []float64) float64 {
	sorted := slices.Clone(values)
	slices.Sort(sorted)
	mid := len(sorted) / 2
	if len(sorted)%2 == 1 {
		return sorted[mid]
	}
	return (sorted[mid-1] + sorted[mid]) / 2
}

// MinListedSeconds is the lightest package the file names. Below it a package
// costs DefaultWeightSeconds in cmd/packagesuites, which is what the
// small contract packages measure, so listing them would only lengthen the file.
const MinListedSeconds = 10

func joinIDs(runIDs []int64) string {
	ids := make([]string, len(runIDs))
	for i, id := range runIDs {
		ids[i] = fmt.Sprint(id)
	}
	return strings.Join(ids, ", ")
}

const fileHeader = `# How long each workspace package's suites take in the package-suites job, in
# seconds, so ` + "`cmd/packagesuites`" + ` can split them over the
# shards by weight instead of by count. One package per line: ` + "`<package>  <seconds>`" + `;
# a script .github/package-suites.split divides also gets ` + "`<package>  <script>  <seconds>`" + `,
# and each of its parts ` + "`<package>  <script>  <part>/<parts>  <seconds>`" + `.
#
# Every shard reads this file from the checkout and computes the split alone, so
# the file must never come from a cache or a previous run: two shards holding
# different weights would run a package twice or not at all.
#
# A package not listed here costs 5 seconds (DEFAULT_WEIGHT_SECONDS). Only
# packages of %d seconds or more are listed, so the file stays short.
#
# Generated by ` + "`go run ./cmd/suiteweights`" + ` from the package-suites job logs of
# main runs %s (every shard green in each): the median of each script's
# seconds, summed per package. Rerun it to refresh; do not edit by hand.
`

// Weights is what the file records: the seconds of each package, split script and part.
type Weights struct {
	Packages map[string]float64
	Scripts  map[Script]float64
	Parts    map[ScriptPart]float64
}

// Render writes the weights file: the header naming the runs it was measured
// from, one line per package of at least MinListedSeconds, heaviest first, then
// one line per split script and per part.
func Render(weights Weights, runIDs, olderIDs []int64) string {
	var out strings.Builder
	fmt.Fprintf(&out, fileHeader, MinListedSeconds, joinIDs(runIDs))
	if len(olderIDs) > 0 {
		fmt.Fprintf(&out, "# Scripts those runs only replayed from the cache are measured in runs %s.\n", joinIDs(olderIDs))
	}
	out.WriteString("\n")
	names := make([]string, 0, len(weights.Packages))
	for name, seconds := range weights.Packages {
		if math.Round(seconds) >= MinListedSeconds {
			names = append(names, name)
		}
	}
	slices.SortFunc(names, func(a, b string) int {
		if d := math.Round(weights.Packages[b]) - math.Round(weights.Packages[a]); d != 0 {
			return int(d)
		}
		return strings.Compare(a, b)
	})
	for _, name := range names {
		fmt.Fprintf(&out, "%s  %d\n", name, int(math.Round(weights.Packages[name])))
	}
	renderScripts(&out, weights.Scripts)
	renderParts(&out, weights.Parts)
	return out.String()
}

// renderScripts writes each split script's own seconds, sorted by package then script.
func renderScripts(out *strings.Builder, scripts map[Script]float64) {
	if len(scripts) == 0 {
		return
	}
	keys := make([]Script, 0, len(scripts))
	for s := range scripts {
		keys = append(keys, s)
	}
	slices.SortFunc(keys, func(a, b Script) int {
		return strings.Compare(a.Package+"\t"+a.Script, b.Package+"\t"+b.Script)
	})
	out.WriteString("\n# Scripts .github/package-suites.split divides, measured whole.\n")
	for _, s := range keys {
		fmt.Fprintf(out, "%s  %s  %d\n", s.Package, s.Script, int(math.Round(scripts[s])))
	}
}

// renderParts writes each part's own seconds, sorted by package, script, then part. A part that
// rounds to 0 gets no line: cmd/packagesuites refuses a file that holds a zero.
func renderParts(out *strings.Builder, parts map[ScriptPart]float64) {
	lines := make([]string, 0, len(parts))
	for p, seconds := range parts {
		if rounded := int(math.Round(seconds)); rounded > 0 {
			lines = append(lines, fmt.Sprintf("%s  %s  %s  %d\n", p.Package, p.Script.Script, p.Part, rounded))
		}
	}
	if len(lines) == 0 {
		return
	}
	slices.Sort(lines)
	out.WriteString("\n# Each part of those scripts, measured on its own.\n")
	out.WriteString(strings.Join(lines, ""))
}
