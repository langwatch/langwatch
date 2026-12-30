package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/dsl"
)

// batchRecorder stands in for /api/evaluations/batch/log_results: it keeps
// every posted body and answers each with the status `answer` picks.
type batchRecorder struct {
	mu     sync.Mutex
	bodies []map[string]any
	answer func(body map[string]any) int
	// refusal is the body of an answer other than 200.
	refusal string
}

func (b *batchRecorder) serve(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		b.mu.Lock()
		b.bodies = append(b.bodies, body)
		status := http.StatusOK
		if b.answer != nil {
			status = b.answer(body)
		}
		b.mu.Unlock()
		w.WriteHeader(status)
		if status != http.StatusOK {
			_, _ = w.Write([]byte(cmp.Or(b.refusal, `{"error":"evaluations[0].status: Invalid input"}`)))
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func (b *batchRecorder) posted() []map[string]any {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]map[string]any{}, b.bodies...)
}

func timestampsOf(body map[string]any) map[string]any {
	ts, _ := body["timestamps"].(map[string]any)
	return ts
}

func datasetLen(body map[string]any) int {
	rows, _ := body["dataset"].([]any)
	return len(rows)
}

// entryToEndWorkflow is Entry (3 rows) -> End, the smallest workflow the
// evaluation loop runs.
func entryToEndWorkflow() *dsl.Workflow {
	return &dsl.Workflow{
		WorkflowID: "wf_eval_closes",
		Name:       "Closes",
		APIKey:     "k",
		Nodes: []dsl.Node{
			{ID: "entry", Type: dsl.ComponentEntry, Data: dsl.Component{
				Outputs: []dsl.Field{{Identifier: "question", Type: dsl.FieldTypeStr}},
				Dataset: &dsl.NodeDataset{Inline: &dsl.DatasetInline{
					Records: map[string][]any{"question": {"a", "b", "c"}},
				}},
			}},
			{ID: "end", Type: dsl.ComponentEnd, Data: dsl.Component{
				Inputs: []dsl.Field{{Identifier: "question", Type: dsl.FieldTypeStr}},
			}},
		},
		Edges: []dsl.Edge{
			{Source: "entry", SourceHandle: "outputs.question", Target: "end", TargetHandle: "inputs.question"},
		},
	}
}

func evaluationStates(events []StreamEvent) []map[string]any {
	var out []map[string]any
	for _, ev := range filterByType(events, "evaluation_state_change") {
		if st, ok := ev.Payload["evaluation_state"].(map[string]any); ok {
			out = append(out, st)
		}
	}
	return out
}

// @scenario "A node that is not an evaluator never lands in the evaluations list"
func TestRecordEntry_NodeWithStatusAndScoreOutputsIsNotAnEvaluatorUnlessItIsOne(t *testing.T) {
	stub := &stubLogResultsClient{}
	evaluator := "evaluator"
	wf := &dsl.Workflow{
		WorkflowID: "wf", APIKey: "k", Name: "n",
		Nodes: []dsl.Node{
			{ID: "entry", Type: dsl.ComponentEntry},
			{ID: "decision", Type: dsl.ComponentCode},
			{ID: "end", Type: dsl.ComponentEnd, Data: dsl.Component{BehaveAs: &evaluator}},
			{ID: "judge", Type: dsl.ComponentEvaluator},
			{ID: "sub_eval", Type: dsl.ComponentCustom, Data: dsl.Component{BehaveAs: &evaluator}},
			{ID: "broken_judge", Type: dsl.ComponentEvaluator},
			{ID: "gated_judge", Type: dsl.ComponentEvaluator},
			{ID: "skipping_judge", Type: dsl.ComponentEvaluator},
			{ID: "erroring_judge", Type: dsl.ComponentEvaluator},
			{ID: "chatty_judge", Type: dsl.ComponentEvaluator},
		},
	}
	r := newEvaluationReporter(ExecuteRequest{Workflow: wf, RunID: "run"}, 1, "https://x", stub, noopLogger{})
	freeText := map[string]any{"status": "Needs a human to look at it", "score": 0.4}
	r.recordEntry(0, map[string]any{"q": "a"}, &ExecuteResult{
		Nodes: map[string]*NodeState{
			"decision":       {ID: "decision", Outputs: freeText},
			"end":            {ID: "end", Outputs: freeText},
			"judge":          {ID: "judge", Outputs: map[string]any{"status": "processed", "score": 1.0, "passed": true}},
			"sub_eval":       {ID: "sub_eval", Outputs: map[string]any{"passed": false}},
			"broken_judge":   {ID: "broken_judge", Status: "error", Error: &NodeError{Message: "evaluator unreachable"}},
			"gated_judge":    {ID: "gated_judge", Status: "skipped"},
			"skipping_judge": {ID: "skipping_judge", Outputs: map[string]any{"status": "skipped", "details": "no expected output"}},
			"erroring_judge": {ID: "erroring_judge", Outputs: map[string]any{"status": "error", "details": "bad input"}},
			"chatty_judge":   {ID: "chatty_judge", Outputs: map[string]any{"status": "Looks fine to me", "score": 1.0}},
		},
	}, "trace", 1)

	require.NoError(t, r.flush(context.Background(), true, false))
	require.Len(t, stub.calls, 1)
	statuses := map[string]any{}
	details := map[string]any{}
	for _, e := range stub.calls[0]["evaluations"].([]any) {
		row := e.(map[string]any)
		statuses[row["evaluator"].(string)] = row["status"]
		details[row["evaluator"].(string)] = row["details"]
	}
	assert.Equal(t, map[string]any{
		"judge": "processed", "sub_eval": "processed", "broken_judge": "error",
		"gated_judge": "skipped", "skipping_judge": "skipped", "erroring_judge": "error", "chatty_judge": "processed",
	}, statuses,
		"only evaluator nodes are evaluations, each with a status the control plane accepts")
	assert.Equal(t, "evaluator unreachable", details["broken_judge"], "a failed evaluator says why")
}

// @scenario "A refused results batch still closes the run and shows the error"
func TestExecuteStream_RefusedResultsBatchStillClosesTheRunAndReportsTheError(t *testing.T) {
	rec := &batchRecorder{answer: func(body map[string]any) int {
		if datasetLen(body) > 0 {
			return http.StatusBadRequest
		}
		return http.StatusOK
	}}
	srv := rec.serve(t)
	eng := New(Options{LangWatchBaseURL: srv.URL})

	events, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
		Workflow: entryToEndWorkflow(), Type: "execute_evaluation", RunID: "run_refused", EvaluateOn: "full",
	}, ExecuteStreamOptions{})
	require.NoError(t, err)
	states := evaluationStates(drain(events))

	posted := rec.posted()
	require.NotEmpty(t, posted)
	closing := posted[len(posted)-1]
	assert.Equal(t, "run_refused", closing["run_id"])
	assert.Contains(t, timestampsOf(closing), "finished_at", "the run must be closed after its results were refused")
	assert.Contains(t, timestampsOf(closing), "stopped_at", "a closed-on-error run is stamped stopped")

	require.NotEmpty(t, states)
	last := states[len(states)-1]
	assert.Equal(t, "error", last["status"], "the Studio must not be told the run succeeded")
	assert.Contains(t, last["error"], "400", "the Studio is shown the control plane's refusal")
}

// slowEvaluationWorkflow is Entry -> LLM -> End, whose LLM row blocks until
// the evaluation is cancelled when run on a blockingLLM.
func slowEvaluationWorkflow(t *testing.T) *dsl.Workflow {
	t.Helper()
	llmConfigJSON, err := json.Marshal(map[string]any{"model": "openai/gpt-5-mini"})
	require.NoError(t, err)
	wf := entryToEndWorkflow()
	wf.Nodes = append(wf.Nodes, dsl.Node{ID: "answer", Type: dsl.ComponentSignature, Data: dsl.Component{
		Parameters: []dsl.Field{{Identifier: "llm", Type: dsl.FieldTypeLLM, Value: llmConfigJSON}},
		Inputs:     []dsl.Field{{Identifier: "question", Type: dsl.FieldTypeStr}},
		Outputs:    []dsl.Field{{Identifier: "answer", Type: dsl.FieldTypeStr}},
	}})
	wf.Edges = []dsl.Edge{
		{Source: "entry", SourceHandle: "outputs.question", Target: "answer", TargetHandle: "inputs.question"},
		{Source: "answer", SourceHandle: "outputs.answer", Target: "end", TargetHandle: "inputs.question"},
	}
	return wf
}

// blockingLLM holds every call until its context ends, so a row stays
// in flight until the evaluation is cancelled.
type blockingLLM struct{ started chan struct{} }

func (b *blockingLLM) Execute(ctx context.Context, _ app.LLMRequest) (*app.LLMResponse, error) {
	select {
	case b.started <- struct{}{}:
	default:
	}
	<-ctx.Done()
	return nil, ctx.Err()
}

func (b *blockingLLM) ExecuteStream(_ context.Context, _ app.LLMRequest) (app.StreamIterator, error) {
	return nil, nil
}

// @scenario "Stopping an evaluation closes the run as stopped"
func TestExecuteStream_StopEvaluationExecutionClosesTheRunAndCancelsIt(t *testing.T) {
	rec := &batchRecorder{}
	srv := rec.serve(t)
	llm := &blockingLLM{started: make(chan struct{}, 1)}
	eng := New(Options{LLM: llm, LangWatchBaseURL: srv.URL})

	wf := slowEvaluationWorkflow(t)

	running, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
		Workflow: wf, Type: "execute_evaluation", RunID: "run_stop", EvaluateOn: "full",
	}, ExecuteStreamOptions{})
	require.NoError(t, err)
	runDone := make(chan []StreamEvent, 1)
	go func() { runDone <- drain(running) }()

	select {
	case <-llm.started:
	case <-time.After(3 * time.Second):
		t.Fatal("evaluation never started a row")
	}

	stop, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
		Workflow: wf, Type: "stop_evaluation_execution", RunID: "run_stop",
	}, ExecuteStreamOptions{})
	require.NoError(t, err)
	stopStates := evaluationStates(drain(stop))

	select {
	case runEvents := <-runDone:
		for _, st := range evaluationStates(runEvents) {
			assert.NotEqual(t, "success", st["status"], "a stopped evaluation must not report success")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the running evaluation was not cancelled by stop_evaluation_execution")
	}

	var stoppedBatch map[string]any
	for _, body := range rec.posted() {
		if body["run_id"] == "run_stop" && timestampsOf(body)["stopped_at"] != nil {
			stoppedBatch = body
		}
	}
	require.NotNil(t, stoppedBatch, "stop must post a batch that stamps stopped_at so the run closes")

	require.NotEmpty(t, stopStates, "stop must answer the Studio with the evaluation's new state")
	last := stopStates[len(stopStates)-1]
	assert.Equal(t, "error", last["status"])
	assert.Equal(t, "run_stop", last["run_id"])
	assert.Contains(t, last["timestamps"], "stopped_at")
}

// @scenario "Stopping an evaluation closes the run as stopped"
func TestExecuteStream_StopEvaluationExecutionClosesARunRunningElsewhere(t *testing.T) {
	rec := &batchRecorder{}
	srv := rec.serve(t)
	eng := New(Options{LangWatchBaseURL: srv.URL})

	stop, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
		Workflow: entryToEndWorkflow(), Type: "stop_evaluation_execution", RunID: "run_on_another_instance",
	}, ExecuteStreamOptions{})
	require.NoError(t, err)
	states := evaluationStates(drain(stop))

	posted := rec.posted()
	require.Len(t, posted, 1, "the stop posts exactly one batch, and never runs the workflow")
	assert.Equal(t, "run_on_another_instance", posted[0]["run_id"])
	assert.Contains(t, timestampsOf(posted[0]), "stopped_at")
	assert.Equal(t, 0, datasetLen(posted[0]), "the stop knows no rows of a run it does not hold")
	require.NotEmpty(t, states)
	assert.Equal(t, "error", states[len(states)-1]["status"])
}

// @scenario "Stopping an evaluation closes the run as stopped"
func TestExecuteStream_StopEvaluationExecutionNeverCancelsAnotherProjectsRun(t *testing.T) {
	rec := &batchRecorder{}
	srv := rec.serve(t)
	eng := New(Options{LangWatchBaseURL: srv.URL})
	ours, theirs := "project_a", "project_b"
	running := entryToEndWorkflow()
	running.ProjectID = &ours
	runCtx, endRun := eng.registerEvaluationRun(context.Background(), ExecuteRequest{Workflow: running, RunID: "run_shared"})
	t.Cleanup(endRun)

	stopper := entryToEndWorkflow()
	stopper.ProjectID = &theirs
	stop, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
		Workflow: stopper, Type: "stop_evaluation_execution", RunID: "run_shared",
	}, ExecuteStreamOptions{})
	require.NoError(t, err)
	drain(stop)

	assert.NoError(t, runCtx.Err(), "a stop from another project must not cancel this project's run")
}

// @scenario "Stopping an evaluation closes the run as stopped"
func TestExecuteStream_StopWhoseBatchIsRefusedSaysSoInsteadOfStopped(t *testing.T) {
	rec := &batchRecorder{answer: func(map[string]any) int { return http.StatusBadGateway }}
	srv := rec.serve(t)
	eng := New(Options{LangWatchBaseURL: srv.URL})

	stop, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
		Workflow: entryToEndWorkflow(), Type: "stop_evaluation_execution", RunID: "run_elsewhere",
	}, ExecuteStreamOptions{})
	require.NoError(t, err)
	states := evaluationStates(drain(stop))

	require.NotEmpty(t, states)
	last := states[len(states)-1]
	assert.Equal(t, "evaluation_results_not_saved", last["error_type"], "a stop that saved nothing must not claim the run stopped")
	assert.NotContains(t, last["timestamps"], "stopped_at")
}

// @scenario "Stopping an evaluation closes the run as stopped"
func TestExecuteStream_StopHereWhoseOwnBatchIsRefusedStillClosesTheRunAsStopped(t *testing.T) {
	rec := &batchRecorder{answer: func(body map[string]any) int {
		if datasetLen(body) == 0 && timestampsOf(body)["stopped_at"] != nil {
			return http.StatusBadGateway // the stop's own closing batch
		}
		return http.StatusOK
	}}
	srv := rec.serve(t)
	llm := &blockingLLM{started: make(chan struct{}, 1)}
	eng := New(Options{LLM: llm, LangWatchBaseURL: srv.URL})
	wf := slowEvaluationWorkflow(t)

	running, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
		Workflow: wf, Type: "execute_evaluation", RunID: "run_here", EvaluateOn: "full",
	}, ExecuteStreamOptions{})
	require.NoError(t, err)
	runDone := make(chan []StreamEvent, 1)
	go func() { runDone <- drain(running) }()
	select {
	case <-llm.started:
	case <-time.After(3 * time.Second):
		t.Fatal("evaluation never started a row")
	}

	stop, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
		Workflow: wf, Type: "stop_evaluation_execution", RunID: "run_here",
	}, ExecuteStreamOptions{})
	require.NoError(t, err)
	stopStates := evaluationStates(drain(stop))
	<-runDone

	require.NotEmpty(t, stopStates)
	last := stopStates[len(stopStates)-1]
	assert.Equal(t, "Evaluation stopped", last["error"], "the run was cancelled here, so the stop answers stopped")
	var ownFinal map[string]any
	for _, body := range rec.posted() {
		if datasetLen(body) > 0 {
			ownFinal = body
		}
	}
	require.NotNil(t, ownFinal, "the run posts its own final batch")
	assert.Contains(t, timestampsOf(ownFinal), "stopped_at", "the run's own final batch records the stop")
}

// recordedLogger keeps every line the engine writes.
type recordedLogger struct {
	mu    sync.Mutex
	lines []string
}

func (l *recordedLogger) write(msg string, keysAndValues ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, fmt.Sprint(append([]any{msg}, keysAndValues...)...))
}
func (l *recordedLogger) Info(msg string, keysAndValues ...any)  { l.write(msg, keysAndValues...) }
func (l *recordedLogger) Warn(msg string, keysAndValues ...any)  { l.write(msg, keysAndValues...) }
func (l *recordedLogger) Error(msg string, keysAndValues ...any) { l.write(msg, keysAndValues...) }

// @scenario "A results batch that was refused is logged by its status"
func TestExecuteStream_ARefusedBatchIsLoggedByItsStatusOnly(t *testing.T) {
	rec := &batchRecorder{
		answer:  func(map[string]any) int { return http.StatusInternalServerError },
		refusal: `{"error":"cannot save ` + promptMarker + `"}`,
	}
	srv := rec.serve(t)
	for kind, lines := range map[string]int{"execute_evaluation": 3, "stop_evaluation_execution": 1} {
		t.Run(kind, func(t *testing.T) {
			logger := &recordedLogger{}
			eng := New(Options{LangWatchBaseURL: srv.URL, Logger: logger})
			events, err := eng.ExecuteStream(context.Background(), ExecuteRequest{
				Workflow: entryToEndWorkflow(), Type: kind, RunID: "run_refused", EvaluateOn: "full",
			}, ExecuteStreamOptions{})
			require.NoError(t, err)
			states := evaluationStates(drain(events))

			require.Len(t, logger.lines, lines)
			for _, line := range logger.lines {
				assert.Contains(t, line, "answered 500")
				assert.NotContains(t, line, promptMarker)
			}
			assert.Contains(t, fmt.Sprint(states[len(states)-1]), promptMarker, "the author still reads the whole answer")
		})
	}
}
