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

// @scenario "An online sample is sent with an origin"
func TestOnlineSampleNamesItsOrigin(t *testing.T) {
	each := seed.EvaluatorCase{Type: "a/b_c", Pass: map[string]any{"input": "in", "contexts": []any{"one"}, "expected_output": "out"}}
	sent, err := json.Marshal(otlpOf("0123456789abcdef0123456789abcdef", traceOf(&each, "t1", seed.SamplePass)))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`{"key":"langwatch.origin","value":{"stringValue":"application"}}`,
		`{"key":"langwatch.labels","value":{"stringValue":"[\"case-a-b-c-end\"]"}}`,
		`{"key":"langwatch.metadata.expected_output","value":{"stringValue":"out"}}`,
		`{"key":"langwatch.input","value":{"stringValue":"{\"type\":\"text\",\"value\":\"in\"}"}}`,
		`"spanId":"0123456789abcdef"`,
	} {
		if !strings.Contains(string(sent), want) {
			t.Errorf("%s is not in %s", want, sent)
		}
	}
}

// onlineWaitFor waits for one trace of each case's pass sample.
func onlineWaitFor(cases ...seed.EvaluatorCase) *onlineWait {
	wait := &onlineWait{waiting: map[onlineTrace]onlineSample{}, state: map[onlineTrace]string{}}
	for index := range cases {
		wait.waiting[onlineTrace{"first " + cases[index].Type, cases[index].Type}] = onlineSample{&cases[index], seed.SamplePass}
	}
	return wait
}

// @scenario "An online sample that got no result is sent again"
func TestOnlineSampleIsSentAgain(t *testing.T) {
	wait, outcomes := onlineWaitFor(seed.EvaluatorCase{Type: "a/b"}), map[EvaluatorKey]EvaluatorOutcome{}
	key := EvaluatorKey{"a/b", seed.PlaceOnline, seed.SamplePass}
	wait.take(map[onlineTrace]EvaluatorOutcome{{"first a/b", "a/b"}: {Status: "in_progress"}}, outcomes)
	product, asked := answering(t, "{}")
	product.saved = map[string]*savedCase{"a/b": {monitorID: "a/b"}}
	if err := product.sendAgain(t.Context(), wait); err != nil || *asked != 1 || wait.resent != 1 || len(wait.waiting) != 2 {
		t.Fatalf("%v: %d calls, %+v", err, *asked, wait)
	}
	wait.take(map[onlineTrace]EvaluatorOutcome{{"first a/b", "a/b"}: {Status: statusProcessed}}, outcomes)
	if len(wait.waiting) != 0 || outcomes[key].Status != statusProcessed || !wait.done(0) {
		t.Errorf("one judged trace did not end the wait for its sample: %+v %+v", wait, outcomes)
	}
}

// @scenario "The wait for online results ends early when only unjudged types are left"
func TestOnlineWaitEndsWithoutUnjudgedTypes(t *testing.T) {
	unjudged := seed.EvaluatorCase{Type: "a/never", Unjudged: "no licence"}
	if wait := onlineWaitFor(unjudged); wait.done(unjudgedWithin/2) || !wait.done(2*unjudgedWithin) || len(wait.late()) != 0 {
		t.Error("a type the old release never judges is waited for as long as any other")
	}
	if wait := onlineWaitFor(unjudged, seed.EvaluatorCase{Type: "a/b"}); wait.done(2 * unjudgedWithin) {
		t.Error("the wait ended before a type that is judged had its result")
	}
}

// @scenario "A missing online result says what became of its run"
func TestMissingOnlineResultSaysWhy(t *testing.T) {
	wait, outcomes := onlineWaitFor(seed.EvaluatorCase{Type: "a/queued"}, seed.EvaluatorCase{Type: "a/lost"}), map[EvaluatorKey]EvaluatorOutcome{}
	wait.take(map[onlineTrace]EvaluatorOutcome{{"first a/queued", "a/queued"}: {Status: "scheduled"}}, outcomes)
	wait.missing(outcomes)
	for name, want := range map[string]string{"a/queued": "is still scheduled", "a/lost": "has no online evaluation run"} {
		if got := outcomes[EvaluatorKey{name, seed.PlaceOnline, seed.SamplePass}]; got.Status != "missing" || !strings.Contains(got.Detail, want) {
			t.Errorf("%s: %+v", name, got)
		}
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
	const busy = `main thread did not answer`
	for name, test := range map[string]struct {
		bodies []string
		asked  int
		want   string
	}{
		"dropped twice":  {[]string{dropped, dropped, processed}, 3, "processed passed=true"},
		"always dropped": {[]string{dropped}, 3, "error (Evaluator cannot be reached)"},
		"too busy once":  {[]string{busy, processed}, 2, "processed passed=true"},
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
