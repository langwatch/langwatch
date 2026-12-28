package cell

import (
	"maps"
	"net/http"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

func judged(passed bool, score float64, label string) EvaluatorOutcome {
	return EvaluatorOutcome{Status: statusProcessed, Passed: &passed, Score: &score, Label: &label}
}

func skippedOutcome() EvaluatorOutcome { return EvaluatorOutcome{Status: "skipped", Detail: "no key"} }

// twoPlaces are one type's outcomes for the pass and the fail sample, the same through the API and online.
func twoPlaces(pass, fail EvaluatorOutcome) EvaluatorFacts {
	facts := EvaluatorFacts{Outcomes: map[EvaluatorKey]EvaluatorOutcome{}}
	for _, place := range []string{seed.PlaceAPI, seed.PlaceOnline} {
		facts.Outcomes[EvaluatorKey{"a/b", place, seed.SamplePass}] = pass
		facts.Outcomes[EvaluatorKey{"a/b", place, seed.SampleFail}] = fail
	}
	return facts
}

// with replaces one online outcome.
func (facts EvaluatorFacts) with(sample string, outcome EvaluatorOutcome) EvaluatorFacts {
	facts.Outcomes = maps.Clone(facts.Outcomes)
	facts.Outcomes[EvaluatorKey{"a/b", seed.PlaceOnline, sample}] = outcome
	return facts
}

type comparison struct {
	name          string
	each          seed.EvaluatorCase
	before, after EvaluatorFacts
	state, detail string
}

func checkComparisons(t *testing.T, comparisons []comparison) {
	t.Helper()
	for index := range comparisons {
		test := &comparisons[index]
		test.each.Type = "a/b"
		result := CompareEvaluators([]seed.EvaluatorCase{test.each}, test.before, test.after)[0]
		if result.State != test.state || !strings.Contains(result.Detail, test.detail) {
			t.Errorf("%s: %q %q, want %q holding %q", test.name, result.State, result.Detail, test.state, test.detail)
		}
	}
}

var (
	good, bad = judged(true, 1, "yes"), judged(false, 0, "no")
	openGap   = &seed.EvaluatorGap{Reason: "not moved", Closes: "the next pull request"}
)

// @scenario "A type that judges the same before and after passes"
func TestCompareSameJudgments(t *testing.T) {
	checkComparisons(t, []comparison{
		{"equal", seed.EvaluatorCase{}, twoPlaces(good, bad), twoPlaces(good, bad), EvaluatorSame, "api, online"},
		{"a score within the tolerance", seed.EvaluatorCase{}, twoPlaces(good, bad), twoPlaces(judged(true, 0.99, "yes"), bad), EvaluatorSame, ""},
		{"a field the case leaves out", seed.EvaluatorCase{Same: []string{"passed"}}, twoPlaces(good, bad), twoPlaces(judged(true, 0.4, "maybe"), bad), EvaluatorSame, ""},
	})
}

// @scenario "A changed result without a known gap fails the run"
func TestCompareChangedJudgments(t *testing.T) {
	unscored := judged(false, 0, "no")
	unscored.Score = nil
	checkComparisons(t, []comparison{
		{"verdict", seed.EvaluatorCase{}, twoPlaces(good, bad), twoPlaces(good, bad).with(seed.SampleFail, judged(true, 0, "no")), EvaluatorChanged,
			`online fail sample: was processed passed=false score=0 label="no", is processed passed=true score=0 label="no"`},
		{"score", seed.EvaluatorCase{}, twoPlaces(good, bad), twoPlaces(good, bad).with(seed.SamplePass, judged(true, 0.9, "yes")), EvaluatorChanged, "online pass sample"},
		{"a score gone", seed.EvaluatorCase{}, twoPlaces(good, bad), twoPlaces(good, unscored), EvaluatorChanged, "api fail sample"},
		{"label", seed.EvaluatorCase{}, twoPlaces(good, bad), twoPlaces(judged(true, 1, "other"), bad), EvaluatorChanged, "api pass sample"},
		{"status", seed.EvaluatorCase{Same: []string{"passed"}}, twoPlaces(good, bad), twoPlaces(good, skippedOutcome()), EvaluatorChanged, "is skipped (no key)"},
		{"no answer", seed.EvaluatorCase{}, twoPlaces(good, bad), EvaluatorFacts{}, EvaluatorChanged, "is missing"},
	})
	failed := typesVerdict([]EvaluatorResult{{Type: "a/b", State: EvaluatorChanged, Detail: "why"}})
	if failed.Result != "fail" || !strings.Contains(failed.Detail, "a/b changed: why") {
		t.Errorf("a changed type: %+v", failed)
	}
}

// @scenario "A known gap that still differs is reported and does not fail the run"
func TestCompareOpenGap(t *testing.T) {
	checkComparisons(t, []comparison{
		{"differs", seed.EvaluatorCase{Gap: openGap}, twoPlaces(good, bad), twoPlaces(good, bad).with(seed.SamplePass, skippedOutcome()), EvaluatorGapOpen, "not moved; closed by: the next pull request; 1 of 4 judgments differ"},
	})
	if passed := typesVerdict([]EvaluatorResult{{State: EvaluatorGapOpen}, {State: EvaluatorSame}, {State: EvaluatorUnjudged}}); passed.Result != "pass" {
		t.Errorf("an open gap: %+v", passed)
	}
	if nothing := typesVerdict(nil); nothing.Result != "fail" {
		t.Errorf("no results at all: %+v", nothing)
	}
}

// @scenario "A known gap that is closed fails the run until its line is removed"
func TestCompareClosedGap(t *testing.T) {
	checkComparisons(t, []comparison{
		{"same", seed.EvaluatorCase{Gap: openGap}, twoPlaces(good, bad), twoPlaces(good, bad), EvaluatorGapClosed, "remove its gap line"},
	})
	if failed := typesVerdict([]EvaluatorResult{{State: EvaluatorGapClosed}}); failed.Result != "fail" {
		t.Errorf("a closed gap: %+v", failed)
	}
}

// @scenario "A type the old release did not judge proves nothing"
func TestCompareUnjudgedBefore(t *testing.T) {
	once := twoPlaces(good, bad).with(seed.SampleFail, skippedOutcome())
	never := twoPlaces(skippedOutcome(), skippedOutcome())
	checkComparisons(t, []comparison{
		{"without a gap", seed.EvaluatorCase{}, once, once, EvaluatorUnproven, "online fail sample skipped (no key)"},
		{"with a gap", seed.EvaluatorCase{Gap: openGap}, once, twoPlaces(good, bad), EvaluatorUnproven, "not judged before"},
		{"never asked", seed.EvaluatorCase{}, EvaluatorFacts{}, twoPlaces(good, bad), EvaluatorUnproven, "never asked"},
		{"as its case says", seed.EvaluatorCase{Unjudged: "no licence"}, never, never, EvaluatorUnjudged, "no licence"},
	})
}

// @scenario "A type that says it is unjudged fails once the old release judges it in any place"
func TestCompareUnjudgedButJudged(t *testing.T) {
	never := twoPlaces(skippedOutcome(), skippedOutcome())
	checkComparisons(t, []comparison{
		{"judged in one place", seed.EvaluatorCase{Unjudged: "no licence"}, never.with(seed.SamplePass, good), never, EvaluatorUnproven, "judged it after all in online"},
		{"judged alike", seed.EvaluatorCase{Unjudged: "no licence"}, twoPlaces(good, good), twoPlaces(good, good), EvaluatorUnproven, "in api, online"},
		{"judged against its case", seed.EvaluatorCase{Unjudged: "no licence"}, twoPlaces(good, bad), twoPlaces(good, bad), EvaluatorUnproven, "remove its unjudged line"},
	})
}

// @scenario "A guardrail that starts to block text it cannot judge fails the run"
func TestCompareGuardrailBlocksUnjudged(t *testing.T) {
	unjudged := func(status string, passed bool) EvaluatorFacts {
		outcome := EvaluatorOutcome{Status: status, Passed: &passed, Detail: "no model"}
		return EvaluatorFacts{Outcomes: map[EvaluatorKey]EvaluatorOutcome{
			{"a/b", seed.PlaceGuardrail, seed.SamplePass}: outcome, {"a/b", seed.PlaceGuardrail, seed.SampleFail}: outcome}}
	}
	each, open := seed.EvaluatorCase{Unjudged: "no licence"}, unjudged("error", true)
	checkComparisons(t, []comparison{
		{"blocks now", each, open, unjudged("error", false), EvaluatorChanged, "now refuses it without judging it: pass sample was error passed=true"},
		{"still lets through", each, open, unjudged("skipped", true), EvaluatorUnjudged, "no licence"},
		{"blocked before too", each, unjudged("error", false), unjudged("error", false), EvaluatorUnjudged, "no licence"},
	})
}

// @scenario "Both samples must be told apart on the old release"
func TestCompareSamplesAlike(t *testing.T) {
	checkComparisons(t, []comparison{
		{"alike", seed.EvaluatorCase{}, twoPlaces(good, good), twoPlaces(good, good), EvaluatorUnproven, "both samples got the same result in api"},
		{"alike in what the case compares", seed.EvaluatorCase{Same: []string{"passed"}}, twoPlaces(good, judged(true, 0, "no")), twoPlaces(good, bad), EvaluatorUnproven, "both samples"},
	})
}

// @scenario "A type that gains a verdict must pass one sample and fail the other"
func TestCompareAddedVerdict(t *testing.T) {
	scored := func(score float64) EvaluatorOutcome { return EvaluatorOutcome{Status: statusProcessed, Score: &score} }
	adds := seed.EvaluatorCase{AddsVerdict: true}
	checkComparisons(t, []comparison{
		{"gained", adds, twoPlaces(scored(1), scored(0.1)), twoPlaces(good, bad), EvaluatorSame, "api, online"},
		{"the wrong way round", adds, twoPlaces(scored(1), scored(0.1)), twoPlaces(bad, good), EvaluatorChanged, "api pass sample"},
		{"none given", adds, twoPlaces(scored(1), scored(0.1)), twoPlaces(scored(1), scored(0.1)), EvaluatorChanged, "api pass sample"},
		{"one was there before", adds, twoPlaces(good, bad), twoPlaces(good, bad), EvaluatorChanged, "api pass sample"},
		{"alike before", adds, twoPlaces(scored(1), scored(1)), twoPlaces(good, bad), EvaluatorUnproven, "both samples"},
	})
}

// @scenario "The upgrade never changes what a person switched on or off"
func TestSwitchesVerdict(t *testing.T) {
	before := map[string]bool{"online a/b": true, "guardrail a/b": false}
	if kept := switchesVerdict(before, maps.Clone(before)); kept.Result != "pass" {
		t.Errorf("kept: %+v", kept)
	}
	for name, after := range map[string]map[string]bool{
		"online a/b was on=true, is on=false":    {"online a/b": false, "guardrail a/b": false},
		"guardrail a/b was on=false, is on=true": {"online a/b": true, "guardrail a/b": true},
		"online a/b is gone":                     {"guardrail a/b": false},
	} {
		if moved := switchesVerdict(before, after); moved.Result != "fail" || !strings.Contains(moved.Detail, name) {
			t.Errorf("%s: %+v", name, moved)
		}
	}
}

// @scenario "An evaluator the upgrade leaves alone keeps its settings"
func TestSettingsVerdict(t *testing.T) {
	before := map[string]SavedEvaluator{"mine": {Type: "a/b", Settings: map[string]any{"prompt": "Is it?", "max": 2.0}}}
	for _, test := range []struct {
		name, result, detail string
		after                map[string]SavedEvaluator
	}{
		{"kept with a new setting", "pass", "1 of 1", map[string]SavedEvaluator{"mine": {Type: "a/b", Settings: map[string]any{"prompt": "Is it?", "max": 2.0, "engine": "judge"}}}},
		{"moved to another type", "pass", "0 of 1", map[string]SavedEvaluator{"mine": {Type: "c/d"}}},
		{"another value", "fail", `mine prompt was "Is it?", is "Was it?"`, map[string]SavedEvaluator{"mine": {Type: "a/b", Settings: map[string]any{"prompt": "Was it?", "max": 2.0}}}},
		{"a setting gone", "fail", "mine lost max", map[string]SavedEvaluator{"mine": {Type: "a/b", Settings: map[string]any{"prompt": "Is it?"}}}},
		{"the evaluator gone", "fail", "mine is gone", nil},
	} {
		if got := settingsVerdict(before, test.after); got.Result != test.result || !strings.Contains(got.Detail, test.detail) {
			t.Errorf("%s: %+v", test.name, got)
		}
	}
}

// @scenario "Only known gaps still call the Python evaluator service"
func TestServiceVerdict(t *testing.T) {
	cases := []seed.EvaluatorCase{{Type: "a/moved"}, {Type: "a/gap", Gap: openGap}}
	if allowed := serviceVerdict(cases, map[string]int{"a/gap": 4, "/topics/batch_clustering": 1}); allowed.Result != "pass" {
		t.Errorf("a known gap: %+v", allowed)
	}
	if refused := serviceVerdict(cases, map[string]int{"a/moved": 3}); refused.Result != "fail" || !strings.Contains(refused.Detail, "a/moved 3 calls") {
		t.Errorf("a moved type: %+v", refused)
	}
	if unknown := serviceVerdict(cases, map[string]int{"a/unlisted": 1}); unknown.Result != "fail" || !strings.Contains(unknown.Detail, "a/unlisted 1 calls") {
		t.Errorf("a type without a case: %+v", unknown)
	}
}

// @scenario "The recorder names the evaluator each call was for"
func TestServiceRecorder(t *testing.T) {
	recorder, err := startServiceRecorder(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = recorder.Close() }()
	for _, path := range []string{"/ragas/faithfulness/evaluate", "/ragas/faithfulness/evaluate", "/presidio/pii_detection/evaluate", "/topics/batch_clustering"} {
		request, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, recorder.url+path, strings.NewReader("{}"))
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		_ = response.Body.Close()
		if response.StatusCode != http.StatusServiceUnavailable {
			t.Errorf("%s answered %d", path, response.StatusCode)
		}
	}
	want := map[string]int{"ragas/faithfulness": 2, "presidio/pii_detection": 1, "/topics/batch_clustering": 1}
	if got := recorder.Calls(); !maps.Equal(got, want) {
		t.Errorf("calls %v, want %v", got, want)
	}
}
