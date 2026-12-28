package cell

import (
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"

	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

// statusProcessed is the only status that carries a judgment; an error or a skip proves nothing.
const statusProcessed = "processed"

// scoreTolerance is how far two scores may sit apart and still count as the same judgment.
const scoreTolerance = 0.02

// EvaluatorKey is one sample judged in one place.
type EvaluatorKey struct{ Type, Place, Sample string }

// EvaluatorOutcome is what a release answered for one key.
type EvaluatorOutcome struct {
	Status string   `json:"status"` // processed, skipped, error, or missing when no answer came
	Passed *bool    `json:"passed,omitempty"`
	Score  *float64 `json:"score,omitempty"`
	Label  *string  `json:"label,omitempty"`
	Detail string   `json:"detail,omitempty"`
}

// SavedEvaluator is an evaluator row as the product answers it.
type SavedEvaluator struct {
	Type     string         `json:"type"`
	Settings map[string]any `json:"settings"`
}

// EvaluatorFacts is everything one release said: each judgment, each switch and each saved evaluator by name.
type EvaluatorFacts struct {
	Outcomes map[EvaluatorKey]EvaluatorOutcome
	Switches map[string]bool
	Saved    map[string]SavedEvaluator
}

// evaluatorReleases are both releases' answers, and what the new one asked of the recorder, by evaluator type or path.
type evaluatorReleases struct {
	before, after EvaluatorFacts
	calls         map[string]int
}

// The states a type ends in; EvaluatorSame, EvaluatorGapOpen and EvaluatorUnjudged do not fail a run.
const (
	EvaluatorSame      = "same"
	EvaluatorGapOpen   = "known gap"
	EvaluatorUnjudged  = "not judged by the old release, as its case says"
	EvaluatorChanged   = "changed"
	EvaluatorGapClosed = "known gap closed"
	EvaluatorUnproven  = "proves nothing"
)

// EvaluatorResult is one type's line in the report.
type EvaluatorResult struct {
	Type   string `json:"type"`
	State  string `json:"state"`
	Detail string `json:"detail"`
}

func (result EvaluatorResult) failed() bool {
	return result.State != EvaluatorSame && result.State != EvaluatorGapOpen && result.State != EvaluatorUnjudged
}

// CompareEvaluators judges every case by its outcomes on both releases, in table order.
func CompareEvaluators(cases []seed.EvaluatorCase, before, after EvaluatorFacts) []EvaluatorResult {
	results := make([]EvaluatorResult, 0, len(cases))
	for index := range cases {
		state, detail := compareEvaluator(&cases[index], evaluatorReleases{before: before, after: after})
		results = append(results, EvaluatorResult{Type: cases[index].Type, State: state, Detail: detail})
	}
	return results
}

func compareEvaluator(each *seed.EvaluatorCase, releases evaluatorReleases) (state, detail string) {
	places := judgedPlaces(each.Type, releases.before)
	if len(places) == 0 {
		return EvaluatorUnproven, "the old release was never asked"
	}
	if each.Unjudged != "" {
		if judged := placesJudgedBefore(each.Type, places, releases.before); len(judged) > 0 {
			return EvaluatorUnproven, "the old release judged it after all in " + strings.Join(judged, ", ") + ": remove its unjudged line from evaluators.json"
		}
		if blocked := blockedUnjudged(each.Type, releases); len(blocked) > 0 {
			return EvaluatorChanged, "its guardrail let text through and now refuses it without judging it: " + strings.Join(blocked, "; ")
		}
		return EvaluatorUnjudged, strings.Join(append([]string{each.Unjudged}, evaluatorDifferences(each, places, releases)...), "; ")
	}
	if unproven := unprovenPlaces(each, places, releases.before); len(unproven) > 0 {
		return EvaluatorUnproven, strings.Join(unproven, "; ")
	}
	differences := evaluatorDifferences(each, places, releases)
	return gapState(each.Gap, places, differences)
}

// blockedUnjudged are the guardrail samples the old release let through and the new one refuses with no judgment.
func blockedUnjudged(evaluatorType string, releases evaluatorReleases) []string {
	var blocked []string
	for _, sample := range seed.EvaluatorSamples {
		was, is := releases.before.outcome(evaluatorType, seed.PlaceGuardrail, sample), releases.after.outcome(evaluatorType, seed.PlaceGuardrail, sample)
		if was.answered(true) && is.answered(false) && is.Status != statusProcessed {
			blocked = append(blocked, fmt.Sprintf("%s sample was %s, is %s", sample, was, is))
		}
	}
	return blocked
}

func (outcome EvaluatorOutcome) answered(passed bool) bool {
	return outcome.Passed != nil && *outcome.Passed == passed
}

func gapState(gap *seed.EvaluatorGap, places, differences []string) (state, detail string) {
	switch {
	case len(differences) == 0 && gap == nil:
		return EvaluatorSame, strings.Join(places, ", ")
	case len(differences) == 0:
		return EvaluatorGapClosed, "judges the same in " + strings.Join(places, ", ") + ": remove its gap line from evaluators.json"
	case gap == nil:
		return EvaluatorChanged, strings.Join(differences, "; ")
	default:
		return EvaluatorGapOpen, fmt.Sprintf("%s; closed by: %s; %d of %d judgments differ, first: %s", gap.Reason, gap.Closes,
			len(differences), len(places)*len(seed.EvaluatorSamples), differences[0])
	}
}

// judgedPlaces are the places the run drove the type in, in the table's order.
func judgedPlaces(evaluatorType string, facts EvaluatorFacts) []string {
	return slices.DeleteFunc(slices.Clone(seed.EvaluatorPlaces), func(place string) bool {
		_, pass := facts.Outcomes[EvaluatorKey{evaluatorType, place, seed.SamplePass}]
		_, fail := facts.Outcomes[EvaluatorKey{evaluatorType, place, seed.SampleFail}]
		return !pass && !fail
	})
}

// placesJudgedBefore are the places where the old release judged at least one sample.
func placesJudgedBefore(evaluatorType string, places []string, before EvaluatorFacts) []string {
	return slices.DeleteFunc(slices.Clone(places), func(place string) bool {
		return !slices.ContainsFunc(seed.EvaluatorSamples, func(sample string) bool {
			return before.outcome(evaluatorType, place, sample).Status == statusProcessed
		})
	})
}

// unprovenPlaces names each place where the old release gave no judgment, or the same one for both samples.
func unprovenPlaces(each *seed.EvaluatorCase, places []string, before EvaluatorFacts) []string {
	var unproven []string
	for _, place := range places {
		pass, fail := before.outcome(each.Type, place, seed.SamplePass), before.outcome(each.Type, place, seed.SampleFail)
		switch {
		case pass.Status != statusProcessed:
			unproven = append(unproven, "not judged before the upgrade: "+place+" pass sample "+pass.String())
		case fail.Status != statusProcessed:
			unproven = append(unproven, "not judged before the upgrade: "+place+" fail sample "+fail.String())
		case pass.same(fail, toldApartBy(each)):
			unproven = append(unproven, "both samples got the same result in "+place+": "+pass.String())
		}
	}
	return unproven
}

// toldApartBy are the fields that must tell the two samples apart on the old release.
func toldApartBy(each *seed.EvaluatorCase) []string {
	if each.AddsVerdict {
		return []string{"score"}
	}
	return each.Compared()
}

// gainsVerdict answers whether only the new release gives this sample a verdict, and the right one.
func gainsVerdict(sample string, was, is EvaluatorOutcome) bool {
	return was.Passed == nil && is.Passed != nil && *is.Passed == (sample == seed.SamplePass)
}

func evaluatorDifferences(each *seed.EvaluatorCase, places []string, releases evaluatorReleases) []string {
	var differences []string
	for _, place := range places {
		for _, sample := range seed.EvaluatorSamples {
			was, is := releases.before.outcome(each.Type, place, sample), releases.after.outcome(each.Type, place, sample)
			if !was.same(is, each.Compared()) || (each.AddsVerdict && !gainsVerdict(sample, was, is)) {
				differences = append(differences, fmt.Sprintf("%s %s sample: was %s, is %s", place, sample, was, is))
			}
		}
	}
	return differences
}

func (facts EvaluatorFacts) outcome(evaluatorType, place, sample string) EvaluatorOutcome {
	if found, ok := facts.Outcomes[EvaluatorKey{evaluatorType, place, sample}]; ok {
		return found
	}
	return EvaluatorOutcome{Status: "missing"}
}

// same compares the status and the named result fields; an unset field only equals an unset one.
func (outcome EvaluatorOutcome) same(other EvaluatorOutcome, fields []string) bool {
	if outcome.Status != other.Status {
		return false
	}
	equal := map[string]bool{
		"passed": equalPointers(outcome.Passed, other.Passed, func(a, b bool) bool { return a == b }),
		"score":  equalPointers(outcome.Score, other.Score, func(a, b float64) bool { return math.Abs(a-b) <= scoreTolerance }),
		"label":  equalPointers(outcome.Label, other.Label, func(a, b string) bool { return a == b }),
	}
	return !slices.ContainsFunc(fields, func(field string) bool { return !equal[field] })
}

func equalPointers[T any](a, b *T, equal func(a, b T) bool) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return equal(*a, *b)
}

func (outcome EvaluatorOutcome) String() string {
	parts := []string{outcome.Status}
	if outcome.Passed != nil {
		parts = append(parts, "passed="+strconv.FormatBool(*outcome.Passed))
	}
	if outcome.Score != nil {
		parts = append(parts, "score="+strconv.FormatFloat(*outcome.Score, 'g', 4, 64))
	}
	if outcome.Label != nil {
		parts = append(parts, "label="+strconv.Quote(*outcome.Label))
	}
	if outcome.Status != statusProcessed && outcome.Detail != "" {
		parts = append(parts, fmt.Sprintf("(%.160s)", outcome.Detail))
	}
	return strings.Join(parts, " ")
}

// evaluatorVerdicts are J1 to J4.
func evaluatorVerdicts(cases []seed.EvaluatorCase, results []EvaluatorResult, releases evaluatorReleases) []Verdict {
	before, after := releases.before, releases.after
	return []Verdict{typesVerdict(results), switchesVerdict(before.Switches, after.Switches), settingsVerdict(before.Saved, after.Saved), serviceVerdict(cases, releases.calls)}
}

func typesVerdict(results []EvaluatorResult) Verdict {
	counts := map[string]int{}
	var failed []string
	for _, each := range results {
		counts[each.State]++
		if each.failed() {
			failed = append(failed, each.Type+" "+each.State+": "+each.Detail)
		}
	}
	summary := make([]string, 0, len(counts))
	for _, state := range slices.Sorted(maps.Keys(counts)) {
		summary = append(summary, fmt.Sprintf("%d %s", counts[state], state))
	}
	return verdict("J1", len(results) > 0 && len(failed) == 0, strings.Join(append([]string{strings.Join(summary, ", ")}, failed...), " // "))
}

func switchesVerdict(before, after map[string]bool) Verdict {
	var moved []string
	for _, name := range slices.Sorted(maps.Keys(before)) {
		is, ok := after[name]
		if !ok {
			moved = append(moved, name+" is gone")
		} else if is != before[name] {
			moved = append(moved, fmt.Sprintf("%s was on=%v, is on=%v", name, before[name], is))
		}
	}
	return verdict("J2", len(before) > 0 && len(moved) == 0, fmt.Sprintf("%d switches read; changed: %v", len(before), moved))
}

func settingsVerdict(before, after map[string]SavedEvaluator) Verdict {
	var changed []string
	kept := 0
	for _, name := range slices.Sorted(maps.Keys(before)) {
		was := before[name]
		is, ok := after[name]
		if !ok {
			changed = append(changed, name+" is gone")
			continue
		}
		if was.Type != is.Type { // moved to another type: J1 judges its results
			continue
		}
		kept++
		changed = append(changed, settingChanges(name, was.Settings, is.Settings)...)
	}
	return verdict("J3", len(before) > 0 && len(changed) == 0, fmt.Sprintf("%d of %d saved evaluators kept their type; changed settings: %v", kept, len(before), changed))
}

// settingChanges names each setting that was saved and has another value or is gone; a new setting is fine.
func settingChanges(name string, was, is map[string]any) []string {
	var changes []string
	for _, key := range slices.Sorted(maps.Keys(was)) {
		if value, ok := is[key]; !ok {
			changes = append(changes, name+" lost "+key)
		} else if !reflect.DeepEqual(was[key], value) {
			old, _ := json.Marshal(was[key])
			current, _ := json.Marshal(value)
			changes = append(changes, fmt.Sprintf("%s %s was %.120s, is %.120s", name, key, old, current))
		}
	}
	return changes
}

// serviceVerdict refuses a call for an evaluator type, unless its case holds a known gap; a type without a case
// is refused too. Other paths of the service, such as topic clustering, are only listed.
func serviceVerdict(cases []seed.EvaluatorCase, calls map[string]int) Verdict {
	gaps := map[string]bool{}
	for index := range cases {
		gaps[cases[index].Type] = cases[index].Gap != nil
	}
	var refused, allowed []string
	for _, name := range slices.SortedFunc(maps.Keys(calls), cmp.Compare) {
		line := fmt.Sprintf("%s %d calls", name, calls[name])
		if gaps[name] || strings.HasPrefix(name, "/") {
			allowed = append(allowed, line)
		} else {
			refused = append(refused, line)
		}
	}
	return verdict("J4", len(refused) == 0, fmt.Sprintf("without a known gap: %v; known gaps and other paths: %v", refused, allowed))
}
