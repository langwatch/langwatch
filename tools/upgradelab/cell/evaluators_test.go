package cell

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/tools/upgradelab/seed"
)

func TestExperimentRows(t *testing.T) {
	for name, test := range map[string]struct{ body, want string }{
		"the target's output": {`{"dataset":[{"index":0,"predicted":{"output":{"passed":true,"score":0.5}}}]}`, "processed passed=true score=0.5"},
		"an evaluation":       {`{"dataset":[{"index":0}],"evaluations":[{"index":0,"status":"skipped","details":"no key"}]}`, "skipped (no key)"},
		"an engine error":     {`{"dataset":[{"index":0,"error":"boom"}]}`, "error (boom)"},
		"an empty output":     {`{"dataset":[{"index":0,"predicted":{"output":{}}}]}`, "skipped"},
		"text for a result":   {`{"dataset":[{"index":0,"predicted":{"output":"yes"}}]}`, `error (the target answered no result: "yes")`},
		"no such row":         {`{"dataset":[{"index":1}]}`, "missing"},
	} {
		var results experimentResults
		if err := json.Unmarshal([]byte(test.body), &results); err != nil {
			t.Fatal(err)
		}
		if got := results.row(0).String(); got != test.want {
			t.Errorf("%s: %q, want %q", name, got, test.want)
		}
	}
}

// Every field a case fills must reach the online evaluation: the trace holds it where the mapping reads it.
func TestTraceHoldsWhatTheMappingReads(t *testing.T) {
	each := seed.EvaluatorCase{Type: "a/b_c", Pass: map[string]any{"input": "in", "contexts": []any{"one"}, "expected_output": "out",
		"conversation": []any{map[string]any{"input": "hello", "output": "hi"}}}}
	trace := traceOf(&each, "t1", seed.SamplePass)
	metadata, _ := trace["metadata"].(map[string]any)
	spans, _ := trace["spans"].([]any)
	span, _ := spans[0].(map[string]any)
	if input, _ := span["input"].(map[string]any); input["value"] != "hello" {
		t.Errorf("the conversation's turn is not the trace's input: %v", span)
	}
	if chunks, _ := span["contexts"].([]any); len(chunks) != 1 {
		t.Errorf("contexts %v", span["contexts"])
	}
	if metadata["expected_output"] != "out" || traceSource("expected_output")["key"] != "expected_output" {
		t.Errorf("expected_output is not in the metadata the mapping reads: %v", metadata)
	}
	if labels, _ := metadata["labels"].([]string); len(labels) != 1 || labels[0] != "case-a-b-c-end" {
		t.Errorf("labels %v", metadata["labels"])
	}
}

func TestPickCases(t *testing.T) {
	picked, err := pickCases("ragas/faithfulness,langevals/llm_boolean")
	if err != nil || len(picked) != 2 {
		t.Errorf("picked %d cases: %v", len(picked), err)
	}
	if _, err := pickCases("ragas/faithfulness,langevals/unknown"); err == nil {
		t.Error("an unknown type was accepted")
	}
}

func TestEvaluatorsReport(t *testing.T) {
	report := &Report{Evaluators: []EvaluatorResult{{Type: "a/b", State: EvaluatorGapOpen, Detail: "one | two"}}, Verdicts: []Verdict{verdict("J1", false, "why")}}
	if text := report.Markdown(); !strings.Contains(text, "| a/b | known gap | one / two |") {
		t.Errorf("the report has no evaluator table:\n%s", text)
	}
	var out strings.Builder
	if code := printEvaluators(&out, report); code != 1 || !strings.Contains(out.String(), "J1 fail: why") {
		t.Errorf("code %d:\n%s", code, out.String())
	}
}
