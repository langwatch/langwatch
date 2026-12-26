package cell

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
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

// answering is a product whose evaluate door answers these bodies in turn, the last one from then on.
func answering(t *testing.T, bodies ...string) (product *evaluatorProduct, asked *int) {
	t.Helper()
	asked = new(int)
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write([]byte(bodies[min(*asked, len(bodies)-1)]))
		*asked++
	}))
	t.Cleanup(server.Close)
	return &evaluatorProduct{url: server.URL, seeder: seed.NewSeeder(seed.ProductInput{})}, asked
}

// @scenario "A dropped connection is asked again, any other error is not"
func TestDroppedConnectionIsAskedAgain(t *testing.T) {
	const dropped, processed = `{"status":"error","details":"Evaluator cannot be reached"}`, `{"status":"processed","passed":true}`
	for name, test := range map[string]struct {
		bodies []string
		asked  int
		want   string
	}{
		"dropped twice":  {[]string{dropped, dropped, processed}, 3, "processed passed=true"},
		"always dropped": {[]string{dropped}, 3, "error (Evaluator cannot be reached)"},
		"another error":  {[]string{`{"status":"error","details":"no key"}`, processed}, 1, "error (no key)"},
		"judged":         {[]string{processed}, 1, "processed passed=true"},
	} {
		product, asked := answering(t, test.bodies...)
		if got := product.evaluate(t.Context(), "/evaluate", nil).String(); got != test.want || *asked != test.asked {
			t.Errorf("%s: %q after %d calls, want %q after %d", name, got, *asked, test.want, test.asked)
		}
	}
}

// @scenario "Head is not judged before the upgrade moved its evaluators"
func TestUnfinishedStepStopsTheRun(t *testing.T) {
	done := []LedgerRow{{ID: "evaluator:move-to-engines", Status: "done"}, {ID: "monitor:move-to-queries", Status: "done"}}
	if err := unfinishedStep(done); err != nil {
		t.Errorf("both steps done: %v", err)
	}
	for name, rows := range map[string][]LedgerRow{
		"still running": {done[0], {ID: "monitor:move-to-queries", Status: "running"}},
		"never started": {done[0]},
	} {
		if err := unfinishedStep(rows); err == nil || !strings.Contains(err.Error(), "monitor:move-to-queries") {
			t.Errorf("%s: %v", name, err)
		}
	}
}
