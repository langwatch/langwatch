package seed

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
)

//go:embed evaluators.json
var evaluatorsJSON []byte

// The places a saved evaluator is used in, each judged before and after the upgrade.
const (
	PlaceAPI        = "api"        // POST /api/evaluations/evaluators/<id>/evaluate
	PlaceOnline     = "online"     // an online evaluation on a trace
	PlaceGuardrail  = "guardrail"  // a guardrail, asked through the API
	PlaceExperiment = "experiment" // a workbench experiment with the evaluator as its target
)

// EvaluatorPlaces are the places in the order a run drives them.
var EvaluatorPlaces = []string{PlaceAPI, PlaceGuardrail, PlaceOnline, PlaceExperiment}

// The two samples of a case: one the evaluator passes, one it does not.
const (
	SamplePass = "pass"
	SampleFail = "fail"
)

// EvaluatorSamples are both samples of a case.
var EvaluatorSamples = []string{SamplePass, SampleFail}

// ResultFields are what a case compares unless it names fewer; the status always counts.
var ResultFields = []string{"passed", "score", "label"}

// EvaluatorGap is a type whose results are known to differ after the upgrade: why, and the work that closes it.
type EvaluatorGap struct {
	Reason string `json:"reason"`
	Closes string `json:"closes"`
}

// EvaluatorCase is one evaluator type: the settings it is saved with and a sample for each verdict.
type EvaluatorCase struct {
	Type     string            `json:"type"`
	Settings map[string]any    `json:"settings"`
	Pass     map[string]any    `json:"pass"`
	Fail     map[string]any    `json:"fail"`
	Same     []string          `json:"same,omitempty"`  // the result fields that must stay; empty: all of ResultFields
	Skips    map[string]string `json:"skips,omitempty"` // place -> why the case does not run there
	// AddsVerdict: the old release answers a score and no verdict, the new one passes the pass sample and fails the other.
	AddsVerdict bool          `json:"addsVerdict,omitempty"`
	Unjudged    string        `json:"unjudged,omitempty"` // why the old release gives this type no verdict on this install
	Gap         *EvaluatorGap `json:"gap,omitempty"`
}

// Sample is the case's input for SamplePass or SampleFail.
func (each *EvaluatorCase) Sample(name string) map[string]any {
	if name == SamplePass {
		return each.Pass
	}
	return each.Fail
}

// Fields are every input field the two samples fill, sorted.
func (each *EvaluatorCase) Fields() []string {
	fields := map[string]bool{}
	for _, sample := range EvaluatorSamples {
		for field := range each.Sample(sample) {
			fields[field] = true
		}
	}
	return slices.Sorted(maps.Keys(fields))
}

// Places are where the case runs: everywhere it does not skip, and as a guardrail only when its type can be one.
func (each *EvaluatorCase) Places(guardrail bool) []string {
	return slices.DeleteFunc(slices.Clone(EvaluatorPlaces), func(place string) bool {
		_, skipped := each.Skips[place]
		return skipped || (place == PlaceGuardrail && !guardrail)
	})
}

// Compared are the result fields that must stay the same for this type; none when the new release adds the verdict.
func (each *EvaluatorCase) Compared() []string {
	switch {
	case each.AddsVerdict:
		return nil
	case len(each.Same) > 0:
		return each.Same
	}
	return ResultFields
}

// EvaluatorCases reads the table, one case per evaluator type, and refuses an incomplete one.
func EvaluatorCases() ([]EvaluatorCase, error) { return parseEvaluatorCases(evaluatorsJSON) }

func parseEvaluatorCases(data []byte) ([]EvaluatorCase, error) {
	var table struct {
		Cases []EvaluatorCase `json:"cases"`
	}
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&table); err != nil {
		return nil, fmt.Errorf("evaluators.json: %w", err)
	}
	seen := map[string]bool{}
	for index := range table.Cases {
		each := &table.Cases[index]
		if seen[each.Type] {
			return nil, fmt.Errorf("evaluators.json: %s has two cases", each.Type)
		}
		seen[each.Type] = true
		if err := each.check(); err != nil {
			return nil, fmt.Errorf("evaluators.json: %s: %w", each.Type, err)
		}
	}
	return table.Cases, nil
}

func (each *EvaluatorCase) check() error {
	switch {
	case each.Type == "" || len(each.Pass) == 0 || len(each.Fail) == 0:
		return fmt.Errorf("needs a type and both samples")
	case each.AddsVerdict && len(each.Same) > 0:
		return fmt.Errorf("a case whose verdict is new has no result field that stays the same")
	case each.Gap != nil && (blank(each.Gap.Reason) || blank(each.Gap.Closes)):
		return fmt.Errorf("a known gap needs its reason and the work that closes it")
	}
	for _, field := range each.Same {
		if !slices.Contains(ResultFields, field) {
			return fmt.Errorf("unknown result field %q", field)
		}
	}
	return each.checkSkips()
}

func (each *EvaluatorCase) checkSkips() error {
	for place, reason := range each.Skips {
		if !slices.Contains(EvaluatorPlaces, place) || place == PlaceAPI {
			return fmt.Errorf("cannot skip the place %q", place)
		}
		if blank(reason) {
			return fmt.Errorf("skipping %s needs a reason", place)
		}
	}
	return nil
}

func blank(text string) bool { return strings.TrimSpace(text) == "" }
