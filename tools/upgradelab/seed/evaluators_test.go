package seed

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// productEvaluator is what the product's own list says of a type.
type productEvaluator struct {
	guardrail bool
	required  []string
}

var (
	evaluatorEntry  = regexp.MustCompile(`^  "([a-z_]+/[a-z_0-9]+)": \{$`)
	guardrailLine   = regexp.MustCompile(`^    isGuardrail: (true|false),`)
	requiredLine    = regexp.MustCompile(`^    requiredFields: \[(.*)$`)
	quotedFieldName = regexp.MustCompile(`"([a-z_]+)"`)
)

// productEvaluators reads modules/evaluator/contract/src/evaluators.generated.ts, the list the product ships.
func productEvaluators(t *testing.T) map[string]*productEvaluator {
	t.Helper()
	path := filepath.Join("..", "..", "..", "modules", "evaluator", "contract", "src", "evaluators.generated.ts")
	data, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		t.Fatal(err)
	}
	listed := map[string]*productEvaluator{}
	var current *productEvaluator
	inRequired := false
	for line := range strings.SplitSeq(string(data), "\n") {
		if match := evaluatorEntry.FindStringSubmatch(line); match != nil {
			current = &productEvaluator{}
			listed[match[1]] = current
			continue
		}
		if current == nil {
			continue
		}
		if match := guardrailLine.FindStringSubmatch(line); match != nil {
			current.guardrail = match[1] == "true"
		}
		inRequired = inRequired || requiredLine.MatchString(line)
		if inRequired {
			for _, field := range quotedFieldName.FindAllStringSubmatch(line, -1) {
				current.required = append(current.required, field[1])
			}
			inRequired = !strings.Contains(line, "]")
		}
	}
	if len(listed) < 30 {
		t.Fatalf("read only %d evaluators from %s: its shape changed", len(listed), path)
	}
	return listed
}

// @scenario "Every evaluator type the product lists has a case"
func TestEveryEvaluatorTypeHasACase(t *testing.T) {
	cases, err := EvaluatorCases()
	if err != nil {
		t.Fatal(err)
	}
	listed := productEvaluators(t)
	for index := range cases {
		each := &cases[index]
		product, ok := listed[each.Type]
		if !ok {
			t.Errorf("%s has a case but the product does not list it", each.Type)
			continue
		}
		delete(listed, each.Type)
		for _, sample := range EvaluatorSamples {
			for _, field := range product.required {
				if _, filled := each.Sample(sample)[field]; !filled {
					t.Errorf("%s: the %s sample lacks the required field %s", each.Type, sample, field)
				}
			}
		}
		if runs := slices.Contains(each.Places(product.guardrail), PlaceGuardrail); runs != product.guardrail {
			t.Errorf("%s: runs as a guardrail %v, the product allows it %v", each.Type, runs, product.guardrail)
		}
	}
	for left := range listed {
		t.Errorf("%s is listed by the product and has no case in evaluators.json", left)
	}
}

// @scenario "A known gap says why it exists and what closes it"
func TestEvaluatorCasesRefuseAnUnexplainedGap(t *testing.T) {
	refused := map[string]string{
		"a gap without a reason":  `"gap":{"reason":" ","closes":"later"}`,
		"a gap nothing closes":    `"gap":{"reason":"why"}`,
		"a skip without a reason": `"skips":{"online":""}`,
		"the API skipped":         `"skips":{"api":"why"}`,
		"an unknown result field": `"same":["cost"]`,
		"an unknown key":          `"gaps":[]`,
	}
	for name, extra := range refused {
		if _, err := parseEvaluatorCases([]byte(`{"cases":[{"type":"a/b","settings":{},"pass":{"input":"x"},"fail":{"input":"y"},` + extra + `}]}`)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	if _, err := parseEvaluatorCases([]byte(`{"cases":[{"type":"a/b","settings":{},"pass":{"input":"x"},"fail":{"input":"y"},"skips":{"online":"why"},"gap":{"reason":"why","closes":"what"}}]}`)); err != nil {
		t.Errorf("a complete case was refused: %v", err)
	}
}
