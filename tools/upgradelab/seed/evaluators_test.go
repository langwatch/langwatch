package seed

import (
	"maps"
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
	retiredEntry    = regexp.MustCompile(`^  \[([A-Z_]+)\]: \{$`)
	retiredTypeID   = regexp.MustCompile(`^export const ([A-Z_]+) = "([a-z_]+/[a-z_0-9]+)";$`)
	retiredRow      = regexp.MustCompile(`^const ([a-zA-Z]+): RetiredEvaluator = \{$`)
	retiredRowBase  = regexp.MustCompile(`^  \.\.\.([a-zA-Z]+),$`)
	retiredRowType  = regexp.MustCompile(`^  "([a-z_]+/[a-z_0-9]+)": ([a-zA-Z]+),$`)
	guardrailLine   = regexp.MustCompile(`^ {4,6}isGuardrail: (true|false),`)
	requiredLine    = regexp.MustCompile(`^ {4,6}requiredFields: \[(.*)$`)
	quotedFieldName = regexp.MustCompile(`"([a-z_]+)"`)
)

// sourceLines are the lines of one of the product's own files, by its path from the repository root.
func sourceLines(t *testing.T, file string) []string {
	t.Helper()
	data, err := os.ReadFile(filepath.Clean(filepath.Join("..", "..", "..", filepath.FromSlash(file))))
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(string(data), "\n")
}

// readEvaluators reads what the lines say of each type; typeOf names the type an entry's first line opens.
func readEvaluators(lines []string, typeOf func(line string) (string, bool)) map[string]*productEvaluator {
	listed := map[string]*productEvaluator{}
	var current *productEvaluator
	inRequired := false
	for _, line := range lines {
		if name, opens := typeOf(line); opens {
			current = &productEvaluator{}
			listed[name] = current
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
	return listed
}

// productEvaluators reads EvaluatorListFile, the list the product ships.
func productEvaluators(t *testing.T) map[string]*productEvaluator {
	t.Helper()
	listed := readEvaluators(sourceLines(t, EvaluatorListFile), func(line string) (string, bool) {
		match := evaluatorEntry.FindStringSubmatch(line)
		if match == nil {
			return "", false
		}
		return match[1], true
	})
	if len(listed) < 20 {
		t.Fatalf("read only %d evaluators from %s: its shape changed", len(listed), EvaluatorListFile)
	}
	return listed
}

// retiredEvaluators reads RetiredEvaluatorListFile, the types a saved evaluator can still name.
func retiredEvaluators(t *testing.T) map[string]*productEvaluator {
	t.Helper()
	lines := sourceLines(t, RetiredEvaluatorListFile)
	types := map[string]string{}
	for _, line := range lines {
		if match := retiredTypeID.FindStringSubmatch(line); match != nil {
			types[match[1]] = match[2]
		}
	}
	retired := readEvaluators(lines, func(line string) (string, bool) {
		match := retiredEntry.FindStringSubmatch(line)
		if match == nil {
			return "", false
		}
		name, known := types[match[1]]
		return name, known
	})
	if len(retired) == 0 {
		t.Fatalf("read no retired evaluator from %s: its shape changed", RetiredEvaluatorListFile)
	}
	return retired
}

// retiredRows reads one of RetiredRowsFiles; a row that spreads another starts from what that one says.
func retiredRows(t *testing.T, file string) map[string]*productEvaluator {
	t.Helper()
	lines := sourceLines(t, file)
	rows := readEvaluators(lines, func(line string) (string, bool) {
		match := retiredRow.FindStringSubmatch(line)
		if match == nil {
			return "", false
		}
		return match[1], true
	})
	retired := map[string]*productEvaluator{}
	name := ""
	for _, line := range lines {
		if match := retiredRow.FindStringSubmatch(line); match != nil {
			name = match[1]
		}
		if match := retiredRowBase.FindStringSubmatch(line); len(match) > 1 && rows[name] != nil && rows[match[1]] != nil {
			rows[name].guardrail = rows[name].guardrail || rows[match[1]].guardrail
			rows[name].required = append(rows[name].required, rows[match[1]].required...)
		}
		if match := retiredRowType.FindStringSubmatch(line); len(match) > 2 && rows[match[2]] != nil {
			retired[match[1]] = rows[match[2]]
		}
	}
	if len(retired) == 0 {
		t.Fatalf("read no retired evaluator from %s: its shape changed", file)
	}
	return retired
}

// @scenario "Every evaluator type the product lists or has retired has a case"
func TestEveryEvaluatorTypeHasACase(t *testing.T) {
	cases, err := EvaluatorCases()
	if err != nil {
		t.Fatal(err)
	}
	listed := productEvaluators(t)
	maps.Copy(listed, retiredEvaluators(t))
	for _, file := range RetiredRowsFiles {
		maps.Copy(listed, retiredRows(t, file))
	}
	for index := range cases {
		each := &cases[index]
		product, ok := listed[each.Type]
		if !ok {
			t.Errorf("%s has a case but the product neither lists nor retired it", each.Type)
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
		t.Errorf("%s is listed or retired by the product and has no case in evaluators.json", left)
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
		"a new verdict compared":  `"addsVerdict":true,"same":["passed"]`,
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
