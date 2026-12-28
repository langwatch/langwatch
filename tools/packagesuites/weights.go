package packagesuites

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// DefaultWeightSeconds is what a package costs when the weights file does not name it.
const DefaultWeightSeconds = 5.0

// Weights is the weights file: package seconds, in file order, and the own seconds of split
// scripts and of their parts.
type Weights struct {
	Packages map[string]float64
	// Order is the packages in the order the file names them.
	Order   []string
	Scripts map[string]float64
	// Parts is each measured part, by PartName.
	Parts map[string]float64
}

var weightLine = regexp.MustCompile(`^(\S+)(?:\s+(\S+?)(?:\s+(\d+/\d+))?)?\s+(\d+(?:\.\d+)?)$`)

var splitLine = regexp.MustCompile(`^(\S+)\s+(\S+)\s+(\d+)$`)

// ScriptWeightKey is the key of a script's own line in the weights file.
func ScriptWeightKey(pkg, script string) string { return pkg + "\t" + script }

// uncommented is a line without its `# note`, trimmed.
func uncommented(raw string) string {
	line, _, _ := strings.Cut(raw, "#")
	return strings.TrimSpace(line)
}

// ParseWeights reads `<package>  [<script>  [<part>/<parts>]]  <seconds>` per line. A bad or
// repeated line is an error: one that parsed to nothing would put the split back to guessing.
func ParseWeights(source, file string) (Weights, []string) {
	weights := Weights{Packages: map[string]float64{}, Scripts: map[string]float64{}, Parts: map[string]float64{}}
	var errs []string
	for index, raw := range strings.Split(source, "\n") {
		line := uncommented(raw)
		if line == "" {
			continue
		}
		if !weights.add(line) {
			errs = append(errs, fmt.Sprintf("::error file=%s,line=%d::'%s' is not '<package>  [<script>  [<part>/<parts>]]  <seconds>' with a positive number, once per package, script or part.", file, index+1, line))
		}
	}
	return weights, errs
}

func (w *Weights) add(line string) bool {
	match := weightLine.FindStringSubmatch(line)
	if match == nil {
		return false
	}
	seconds, err := strconv.ParseFloat(match[4], 64)
	if err != nil || seconds <= 0 {
		return false
	}
	into, key := w.Packages, match[1]
	if match[2] != "" {
		into, key = w.Scripts, ScriptWeightKey(match[1], match[2])
	}
	if match[3] != "" {
		into, key = w.Parts, strings.Join(match[1:4], " ")
	}
	if _, seen := into[key]; seen {
		return false
	}
	into[key] = seconds
	if match[2] == "" {
		w.Order = append(w.Order, key)
	}
	return true
}

// Split is a script the split register divides into Parts runs the balancer places apart.
type Split struct {
	Name, Script string
	Parts        int
}

// ParseSplits reads `<package>  <script>  <parts>` per line, two or more parts, each script once.
func ParseSplits(source, file string) ([]Split, []string) {
	var splits []Split
	var errs []string
	for index, raw := range strings.Split(source, "\n") {
		line := uncommented(raw)
		if line == "" {
			continue
		}
		split, ok := parseSplit(line, splits)
		if !ok {
			errs = append(errs, fmt.Sprintf("::error file=%s,line=%d::'%s' is not '<package>  <script>  <parts>' with two or more parts, once per script.", file, index+1, line))
			continue
		}
		splits = append(splits, split)
	}
	return splits, errs
}

func parseSplit(line string, seen []Split) (Split, bool) {
	match := splitLine.FindStringSubmatch(line)
	if match == nil {
		return Split{}, false
	}
	parts, err := strconv.Atoi(match[3])
	if err != nil || parts < 2 {
		return Split{}, false
	}
	for _, s := range seen {
		if s.Name == match[1] && s.Script == match[2] {
			return Split{}, false
		}
	}
	return Split{Name: match[1], Script: match[2], Parts: parts}, true
}

// SplitProblems is why the split register cannot be followed: a split naming a script no
// package runs, or a script that does not end in `vitest run`, since pnpm appends --shard to its end.
func SplitProblems(splits []Split, discovered []Package, bodyOf func(*Package, string) string) []string {
	var problems []string
	for _, split := range splits {
		pkg := findPackage(discovered, split.Name)
		if pkg == nil || !contains(pkg.Scripts, split.Script) {
			problems = append(problems, fmt.Sprintf("'%s  %s' is split, but no workspace package by that name runs that script. Delete the line, or fix the name.", split.Name, split.Script))
			continue
		}
		if _, ok := VitestArgsFor(bodyOf(pkg, split.Script), nil, ""); !ok {
			problems = append(problems, fmt.Sprintf("'%s  %s' is split, but the script does not end in 'vitest run'.", split.Name, split.Script))
		}
	}
	return problems
}

func findPackage(packages []Package, name string) *Package {
	for i := range packages {
		if packages[i].Name == name {
			return &packages[i]
		}
	}
	return nil
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// PartName is the unit name of a split script's part; every shard derives the same one.
func PartName(pkg, script string, part Part) string {
	return fmt.Sprintf("%s %s %d/%d", pkg, script, part.Index, part.Total)
}

// UnitsFor is each package's unsplit scripts as one unit, then each part of each split script.
// An excluded package stays whole, since it runs nothing.
func UnitsFor(packages []*Package, splits []Split, excluded map[string]string) []*Unit {
	var units []*Unit
	for _, pkg := range packages {
		units = append(units, unitsOf(pkg, splits, excluded)...)
	}
	return units
}

func unitsOf(pkg *Package, splits []Split, excluded map[string]string) []*Unit {
	own := ownSplits(pkg, splits, excluded)
	var rest []string
	for _, script := range pkg.Scripts {
		if !splitsScript(own, script) {
			rest = append(rest, script)
		}
	}
	var units []*Unit
	if len(rest) > 0 {
		units = append(units, &Unit{Name: pkg.Name, Pkg: pkg, Scripts: rest})
	}
	for _, split := range own {
		units = append(units, partsOf(pkg, split)...)
	}
	return units
}

// ownSplits is the splits of a package's scripts; none for an excluded package.
func ownSplits(pkg *Package, splits []Split, excluded map[string]string) []Split {
	if _, skip := excluded[pkg.Name]; skip {
		return nil
	}
	var own []Split
	for _, s := range splits {
		if s.Name == pkg.Name && contains(pkg.Scripts, s.Script) {
			own = append(own, s)
		}
	}
	return own
}

func partsOf(pkg *Package, split Split) []*Unit {
	units := make([]*Unit, 0, split.Parts)
	for at := 1; at <= split.Parts; at++ {
		part := &Part{Index: at, Total: split.Parts}
		units = append(units, &Unit{Name: PartName(pkg.Name, split.Script, *part), Pkg: pkg, Scripts: []string{split.Script}, Part: part})
	}
	return units
}

func splitsScript(splits []Split, script string) bool {
	for _, s := range splits {
		if s.Script == script {
			return true
		}
	}
	return false
}

// UnitWeigher weighs a unit. A part weighs its own line, or a 1/parts share of its script
// without one; a split script weighs its own line, or its package's even share without one.
// The package's other scripts weigh the rest.
func UnitWeigher(weights Weights, excluded map[string]string) func(*Unit) float64 {
	return func(unit *Unit) float64 {
		if _, skip := excluded[unit.Pkg.Name]; skip {
			return 0
		}
		w := packageWeights{weights: weights, pkg: unit.Pkg}
		if unit.Part != nil {
			if own, ok := weights.Parts[unit.Name]; ok {
				return own
			}
			return w.script(unit.Scripts[0]) / float64(unit.Part.Total)
		}
		elsewhere := 0.0
		for _, script := range unit.Pkg.Scripts {
			if !contains(unit.Scripts, script) {
				elsewhere += w.script(script)
			}
		}
		return max(0, w.total()-elsewhere)
	}
}

// packageWeights reads one package's weights.
type packageWeights struct {
	weights Weights
	pkg     *Package
}

func (w packageWeights) total() float64 {
	if total, ok := w.weights.Packages[w.pkg.Name]; ok {
		return total
	}
	return DefaultWeightSeconds
}

// script is a script's own line, or the package's even share without one.
func (w packageWeights) script(script string) float64 {
	if own, ok := w.weights.Scripts[ScriptWeightKey(w.pkg.Name, script)]; ok {
		return own
	}
	return w.total() / float64(len(w.pkg.Scripts))
}
