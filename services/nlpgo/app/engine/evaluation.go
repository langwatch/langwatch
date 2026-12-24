package engine

import (
	"bytes"
	"context"
	cryptorand "crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	mathrand "math/rand"
	"net/http"
	"sort"
	"sync"
	"time"

	"go.opentelemetry.io/otel/trace"

	"github.com/langwatch/langwatch/pkg/logsafe"
	"github.com/langwatch/langwatch/pkg/otelsetup"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/dataset"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/dsl"
)

// newRowTraceID mints a random W3C trace id for one evaluated dataset
// row. Crypto randomness keeps collisions out of the question across
// concurrent evaluations. crypto/rand.Read never returns an error (it
// aborts the process when entropy is unavailable), so the retry only
// guards the 2^-128 all-zero draw, which W3C deems invalid; bounded
// so a hypothetically broken source cannot spin forever.
func newRowTraceID() trace.TraceID {
	var tid trace.TraceID
	for attempt := 0; attempt < 4 && !tid.IsValid(); attempt++ {
		_, _ = cryptorand.Read(tid[:])
	}
	if !tid.IsValid() {
		panic("crypto/rand produced repeated all-zero trace ids")
	}
	return tid
}

// newDeterministicRand returns a math/rand source seeded with the
// given int64. Used by splitTrainTest to reproduce sklearn's
// random_state behavior — we don't need cryptographic randomness here
// since the goal is "same seed → same shuffle for re-runnable evals".
func newDeterministicRand(seed int64) *mathrand.Rand {
	return mathrand.New(mathrand.NewSource(seed)) //nolint:gosec // evaluation row shuffle RNG is reproducibility-keyed, not security-sensitive
}

// evalLogResultsClient posts an evaluation batch to the LangWatch
// control-plane (/api/evaluations/batch/log_results). Behind an
// interface so tests can inject a stub server. Real implementations
// hit the URL via http.Client; the engine builds the batch payload
// out of per-entry workflow runs + evaluator outputs.
type evalLogResultsClient interface {
	postBatch(ctx context.Context, baseURL, apiKey string, body []byte) error
}

type httpEvalLogResultsClient struct {
	client  *http.Client
	timeout time.Duration
}

func newHTTPEvalLogResultsClient() *httpEvalLogResultsClient {
	return &httpEvalLogResultsClient{
		client:  http.DefaultClient,
		timeout: 60 * time.Second,
	}
}

func (c *httpEvalLogResultsClient) postBatch(ctx context.Context, baseURL, apiKey string, body []byte) error {
	if baseURL == "" {
		return fmt.Errorf("evaluation: langwatch base URL is empty — batch results cannot be posted")
	}
	if apiKey == "" {
		return fmt.Errorf("evaluation: workflow.api_key is empty — batch/log_results requires it as X-Auth-Token")
	}
	url := baseURL + "/api/evaluations/batch/log_results"
	reqCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("evaluation: build request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Auth-Token", apiKey)
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := c.client.Do(req)
	if err != nil {
		return fmt.Errorf("evaluation: post batch: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return &batchRefusedError{status: resp.StatusCode, body: body}
	}
	return nil
}

// batchRefusedError is an answer other than 2xx to a results batch. The caller
// reads what it said, which can quote the results.
type batchRefusedError struct {
	status int
	body   []byte
}

func (e *batchRefusedError) Error() string {
	return fmt.Sprintf("evaluation: batch/log_results returned %d: %s", e.status, e.body)
}

// LogRefusal states the answer for a log line.
func (e *batchRefusedError) LogRefusal() logsafe.Refusal {
	return logsafe.Refusal{Status: e.status, Body: e.body}
}

// evaluationReporter accumulates per-entry results and posts batches
// to the LangWatch control-plane. Mirrors langwatch_nlp's
// EvaluationReporting (langwatch_nlp/studio/dspy/evaluation.py).
type evaluationReporter struct {
	wf                *dsl.Workflow
	runID             string
	workflowVersionID string
	createdAt         int64
	total             int
	progress          int

	mu      sync.Mutex
	dataset []map[string]any
	evals   []map[string]any

	logResults evalLogResultsClient
	baseURL    string
	logger     Logger
}

// newEvaluationReporter constructs an evaluationReporter. The reporter
// keeps the rolling batch in memory and posts it on each tick (final
// flush carries finished_at).
func newEvaluationReporter(req ExecuteRequest, total int, baseURL string, logResults evalLogResultsClient, logger Logger) *evaluationReporter {
	return &evaluationReporter{
		wf:                req.Workflow,
		runID:             req.RunID,
		workflowVersionID: req.WorkflowVersionID,
		createdAt:         time.Now().UnixMilli(),
		total:             total,
		dataset:           make([]map[string]any, 0, total),
		evals:             make([]map[string]any, 0, total),
		logResults:        logResults,
		baseURL:           baseURL,
		logger:            logger,
	}
}

// progressCount returns the current number of recorded entries under
// the same mutex `recordEntry` writes with. Callers in different
// goroutines (the worker pool emits per-row progress events) MUST go
// through this helper rather than reading `r.progress` directly to
// avoid a data race.
func (r *evaluationReporter) progressCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.progress
}

// recordEntry appends one dataset entry's predicted outputs + per-node
// evaluator results to the rolling batch. Mirrors EvaluationReporting.
// add_to_batch (Python) — the dataset list captures workflow predictions,
// the evaluations list captures per-evaluator-node scores keyed by index.
func (r *evaluationReporter) recordEntry(index int, entry map[string]any, result *ExecuteResult, traceID string, duration int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.progress++
	predicted := map[string]any{
		"index":    index,
		"entry":    entry,
		"duration": duration,
	}
	if traceID != "" {
		predicted["trace_id"] = traceID
	}
	if result != nil {
		if result.Result != nil {
			predicted["predicted"] = result.Result
		}
		if result.TotalCost > 0 {
			predicted["cost"] = result.TotalCost
		}
		if result.Error != nil {
			predicted["error"] = result.Error.Message
		}
	}
	r.dataset = append(r.dataset, predicted)

	if result == nil || result.Nodes == nil {
		return
	}
	for nodeID, ns := range result.Nodes {
		node, ok := lookupNode(r.wf, nodeID)
		if !ok || !isEvaluatorNode(node) || ns == nil {
			continue
		}
		nodeName := nodeID
		if node.Data.Name != nil && *node.Data.Name != "" {
			nodeName = *node.Data.Name
		}
		eval := map[string]any{
			"evaluator": nodeID,
			"name":      nodeName,
			"status":    evaluationStatus(ns),
			"index":     index,
			"duration":  ns.DurationMS,
		}
		if v, ok := ns.Outputs["score"]; ok {
			eval["score"] = v
		}
		if v, ok := ns.Outputs["passed"]; ok {
			eval["passed"] = v
		}
		if v, ok := ns.Outputs["label"]; ok && v != "" {
			eval["label"] = v
		}
		if v, ok := ns.Outputs["details"]; ok && v != "" {
			eval["details"] = v
		}
		if ns.Error != nil {
			eval["details"] = ns.Error.Message
		}
		if v, ok := ns.Outputs["cost"]; ok {
			if cm, isMap := v.(map[string]any); isMap {
				if amount, hasAmount := cm["amount"]; hasAmount {
					eval["cost"] = amount
				}
			} else {
				eval["cost"] = v
			}
		}
		r.evals = append(r.evals, eval)
	}
}

// isEvaluatorNode says whether a node is an evaluator by what it is, never by
// its output names: an evaluator block, or a custom (sub-workflow) node set to
// behave as one. An End node that behaves as an evaluator is the workflow's own
// result, not a per-row evaluation, as it was in the Python engine.
func isEvaluatorNode(node *dsl.Node) bool {
	if node.Type == dsl.ComponentEvaluator {
		return true
	}
	return node.Type != dsl.ComponentEnd && node.Data.BehaveAs != nil && *node.Data.BehaveAs == "evaluator"
}

// evaluationStatus is the one status the control plane accepts for an
// evaluator's row: a failed node is "error", a skipped one "skipped", and a
// node that reports none of the three (a sub-workflow evaluator) "processed".
func evaluationStatus(ns *NodeState) string {
	if ns.Error != nil {
		return "error"
	}
	if ns.Status == "skipped" {
		return "skipped"
	}
	switch status, _ := ns.Outputs["status"].(string); status {
	case "processed", "skipped", "error":
		return status
	default:
		return "processed"
	}
}

func lookupNode(w *dsl.Workflow, id string) (*dsl.Node, bool) {
	if w == nil {
		return nil, false
	}
	for i := range w.Nodes {
		if w.Nodes[i].ID == id {
			return &w.Nodes[i], true
		}
	}
	return nil, false
}

// flush builds and posts the current batch, optionally with finished_at
// stamped on the timestamps. Mirrors EvaluationReporting.send_batch (Python).
// Resets the dataset+evals slices regardless of post outcome — Python's
// behavior, so retries don't double-count entries.
func (r *evaluationReporter) flush(ctx context.Context, finished, stopped bool) error {
	r.mu.Lock()
	body := r.buildBodyLocked(finished, stopped)
	r.dataset = r.dataset[:0]
	r.evals = r.evals[:0]
	r.mu.Unlock()
	if r.logResults == nil {
		return nil
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("evaluation: marshal batch: %w", err)
	}
	apiKey := ""
	if r.wf != nil {
		apiKey = r.wf.APIKey
	}
	return r.logResults.postBatch(ctx, r.baseURL, apiKey, raw)
}

func (r *evaluationReporter) buildBodyLocked(finished, stopped bool) map[string]any {
	now := time.Now().UnixMilli()
	timestamps := map[string]any{
		"created_at": r.createdAt,
	}
	if finished {
		timestamps["finished_at"] = now
	}
	if stopped {
		timestamps["stopped_at"] = now
	}
	body := map[string]any{
		"run_id":      r.runID,
		"dataset":     append([]map[string]any{}, r.dataset...),
		"evaluations": append([]map[string]any{}, r.evals...),
		"timestamps":  timestamps,
	}
	// A stop request knows nothing of the run's rows, so it reports no counts.
	if r.total > 0 {
		body["progress"] = r.progress
		body["total"] = r.total
	}
	if r.workflowVersionID != "" {
		body["workflow_version_id"] = r.workflowVersionID
	}
	if r.wf != nil {
		// Same dual-key shape as Python (langwatch_nlp/studio/dspy/
		// evaluation.py:238-247): if experiment_id is set the receiver
		// uses it as-is; otherwise it falls back to experiment_slug =
		// workflow_id. Matching this lets the existing
		// processBatchEvaluation route handle our payload unchanged.
		if r.wf.ExperimentID != nil && *r.wf.ExperimentID != "" {
			body["experiment_id"] = *r.wf.ExperimentID
			body["name"] = nil
		} else {
			body["experiment_slug"] = r.wf.WorkflowID
			body["name"] = r.wf.Name + " - Evaluations"
		}
		body["workflow_id"] = r.wf.WorkflowID
	}
	return body
}

// executeEvaluationStream iterates the workflow over the dataset entries
// the user selected (via evaluate_on / dataset_entry), runs the engine
// per entry, accumulates results in an evaluationReporter, and posts a
// final batch to /api/evaluations/batch/log_results so the experiment
// dashboard populates. Mirrors langwatch_nlp's
// execute_evaluation.py + dspy/evaluation.py — without those, the SSE
// frames can land cleanly but the experiment runs page stays at the
// previous run forever (rchaves dogfood 2026-04-29 saw run_kM3T... on
// the wire but nothing on /experiments/<id>).
func (e *Engine) executeEvaluationStream(ctx context.Context, req ExecuteRequest, traceID string, started time.Time, out chan<- StreamEvent) {
	// Emit running first so Studio's reducer always sees a clean
	// running → success/error transition even when the dataset itself
	// is misconfigured (Python's reducer assumes the same shape).
	emit(ctx, out, workflowRunningEvent(req, traceID, started, true))
	entries, err := selectEvaluationEntries(req.Workflow, req.EvaluateOn, req.DatasetEntry)
	if err != nil {
		emit(ctx, out, workflowErrorEvent(req, traceID, &NodeError{
			Type:    "invalid_dataset",
			Message: err.Error(),
		}, true))
		emit(ctx, out, doneEvent(traceID, newRunState(req.Workflow), started))
		return
	}
	total := len(entries)
	runCtx, endRun := e.registerEvaluationRun(ctx, req)
	defer endRun()

	reporter := newEvaluationReporter(req, total, e.langwatchBaseURL, newHTTPEvalLogResultsClient(), e.logger)
	// Initial empty batch — mirrors Python's reporting.send_batch() at
	// kickoff (langwatch_nlp/studio/execute/execute_evaluation.py:167)
	// so the experiment row exists in the dashboard before any results
	// land. Failure is non-fatal — the iteration will retry on every
	// flush.
	if err := reporter.flush(ctx, false, false); err != nil {
		e.logger.Warn("evaluation: initial empty batch post failed", "cause", logsafe.Cause(err))
	}

	// Run rows through a worker pool — Python's DSPy Evaluate uses
	// num_threads=10 (langwatch_nlp/studio/execute/execute_evaluation.py:144).
	// Sequential iteration was ~10x slower than Python on the same
	// dataset; a 3.2.0 customer's 26-row eval (3.2.0 prod) felt sluggish
	// before this. Cap at the same default and bound at the row count.
	const defaultEvalConcurrency = 10
	concurrency := defaultEvalConcurrency
	if total < concurrency {
		concurrency = total
	}
	if concurrency < 1 {
		concurrency = 1
	}
	type job struct {
		index int
		entry map[string]any
	}
	jobs := make(chan job, concurrency)
	var wg sync.WaitGroup
	wg.Add(concurrency)
	for w := 0; w < concurrency; w++ {
		go func() {
			defer wg.Done()
			for j := range jobs {
				if runCtx.Err() != nil {
					continue // drain remaining jobs to let producer finish
				}
				entryStart := time.Now()
				// Each entry gets its own REAL trace: detach from the
				// evaluation request's span and pin a fresh W3C trace id
				// via the context-aware ID generator, recording that same
				// id on the result row. The previous shape minted a ULID
				// per row that no exported span ever carried (ingestion
				// does not re-home spans by the langwatch.trace_id
				// attribute), so every "view trace" link on evaluate runs
				// resolved to Trace not found.
				rowTraceID := newRowTraceID()
				rowCtx := trace.ContextWithSpanContext(runCtx, trace.SpanContext{})
				rowCtx = otelsetup.WithTraceIDOverride(rowCtx, rowTraceID)
				entryReq := ExecuteRequest{
					Workflow:  req.Workflow,
					Inputs:    j.entry,
					Origin:    req.Origin,
					ProjectID: req.ProjectID,
					ThreadID:  req.ThreadID,
					TraceID:   rowTraceID.String(),
					Type:      "execute_flow",
				}
				entryRes, err := e.Execute(rowCtx, entryReq)
				duration := elapsedMS(entryStart)
				var entryTraceID string
				if entryRes != nil {
					entryTraceID = entryRes.TraceID
				}
				if err != nil && entryRes == nil {
					// Surface the error as a dataset row but don't
					// abort the whole evaluation — Python's DSPy
					// Evaluate continues past per-row failures
					// (provide_traceback=True), and the UI renders
					// failed rows in red rather than stopping at the
					// first one.
					entryRes = &ExecuteResult{
						Status: "error",
						Error:  &NodeError{Type: "engine_error", Message: err.Error()},
					}
				}
				reporter.recordEntry(j.index, j.entry, entryRes, entryTraceID, duration)
				// Read progress through the synchronized helper —
				// reporter.progress lives behind the same mutex
				// recordEntry uses; reading the field directly across
				// goroutines is a data race (CodeRabbit critical on
				// PR #3607).
				progress := evaluationProgressEvent(req, traceID, reporter.progressCount(), total, started)
				addRowUsage(progress, entryRes)
				emit(ctx, out, progress)
			}
		}()
	}
	for i, entry := range entries {
		if runCtx.Err() != nil {
			break
		}
		jobs <- job{index: i, entry: entry}
	}
	close(jobs)
	wg.Wait()

	e.finishEvaluation(ctx, runCtx, evaluationEnd{req: req, reporter: reporter, traceID: traceID, started: started, out: out})
}

// evaluationEnd is what finishEvaluation needs from the run it closes.
type evaluationEnd struct {
	req      ExecuteRequest
	reporter *evaluationReporter
	traceID  string
	started  time.Time
	out      chan<- StreamEvent
}

// finishEvaluation posts the final batch and emits the run's one terminal
// state. A stopped or disconnected run still posts its partial results, so the
// flush never rides the cancelled context; Python stamped both timestamps.
func (e *Engine) finishEvaluation(ctx, runCtx context.Context, end evaluationEnd) {
	req, reporter, traceID, started, out := end.req, end.reporter, end.traceID, end.started, end.out
	canceled := runCtx.Err() != nil
	err := reporter.flush(context.WithoutCancel(ctx), true, canceled)
	if err != nil {
		e.logger.Warn("evaluation: final batch post failed, closing the run without its results", "cause", logsafe.Cause(err))
		// A run closes only on a batch carrying finished_at or stopped_at.
		if closeErr := reporter.flush(context.WithoutCancel(ctx), true, true); closeErr != nil {
			e.logger.Warn("evaluation: closing batch post failed, the run stays open", "cause", logsafe.Cause(closeErr))
		}
	}
	// The terminal state follows what was posted: a stop landing after every
	// row finished leaves a finished run, and the stream says so.
	switch {
	case canceled:
		emit(ctx, out, stoppedEvaluationEvent(req, traceID))
	case err != nil:
		emit(ctx, out, workflowErrorEvent(req, traceID, resultsNotSavedError(err), true))
	default:
		emit(ctx, out, workflowSuccessEvent(req, traceID, newRunState(req.Workflow), started, true))
	}
	emit(ctx, out, doneEvent(traceID, newRunState(req.Workflow), started))
}

func resultsNotSavedError(err error) *NodeError {
	return &NodeError{
		Type:    "evaluation_results_not_saved",
		Message: "evaluation results could not be saved: " + err.Error(),
	}
}

// evaluationRun is one evaluation running in this process, by run id, so a
// stop_evaluation_execution event landing here can cancel it.
type evaluationRun struct{ cancel context.CancelFunc }

// evaluationRunKey scopes a run id to the project the control plane stamped on
// the workflow, so a stop from one project never reaches another's run.
func evaluationRunKey(wf *dsl.Workflow, runID string) string {
	project := ""
	if wf != nil && wf.ProjectID != nil {
		project = *wf.ProjectID
	}
	return project + "\x00" + runID
}

// registerEvaluationRun derives the context an evaluation's rows run under and
// records it by project and run id; the returned func cancels it and forgets it.
func (e *Engine) registerEvaluationRun(ctx context.Context, req ExecuteRequest) (context.Context, func()) {
	runCtx, cancel := context.WithCancel(ctx)
	if req.RunID == "" {
		return runCtx, cancel
	}
	key := evaluationRunKey(req.Workflow, req.RunID)
	run := &evaluationRun{cancel: cancel}
	e.evalRuns.Store(key, run)
	return runCtx, func() {
		cancel()
		e.evalRuns.CompareAndDelete(key, run)
	}
}

// stopEvaluationStream answers the Studio's Stop: it cancels the run when it
// runs in this process and posts a batch stamping stopped_at, so the run
// closes wherever its rows run (as the Python engine did).
func (e *Engine) stopEvaluationStream(ctx context.Context, req ExecuteRequest, traceID string) <-chan StreamEvent {
	out := make(chan StreamEvent, 2)
	go func() {
		defer close(out)
		started := time.Now()
		emit(ctx, out, e.stopEvaluation(ctx, req, traceID))
		emit(ctx, out, doneEvent(traceID, newRunState(req.Workflow), started))
	}()
	return out
}

// stopEvaluation cancels the run when it runs here and posts the stop batch.
// It answers "stopped" only when the run was stopped here or the batch landed;
// otherwise the Studio is told the stop was not saved, so it can try again.
func (e *Engine) stopEvaluation(ctx context.Context, req ExecuteRequest, traceID string) StreamEvent {
	stoppedHere := false
	if run, ok := e.evalRuns.Load(evaluationRunKey(req.Workflow, req.RunID)); ok && req.RunID != "" {
		run.(*evaluationRun).cancel()
		stoppedHere = true
	}
	if req.RunID == "" {
		return workflowErrorEvent(req, traceID, resultsNotSavedError(errors.New("the stop names no run")), true)
	}
	reporter := newEvaluationReporter(req, 0, e.langwatchBaseURL, newHTTPEvalLogResultsClient(), e.logger)
	if err := reporter.flush(ctx, true, true); err != nil && !stoppedHere {
		e.logger.Warn("evaluation: stop batch post failed, the run stays open", "cause", logsafe.Cause(err), "run_id", req.RunID)
		return workflowErrorEvent(req, traceID, resultsNotSavedError(err), true)
	}
	return stoppedEvaluationEvent(req, traceID)
}

// stoppedEvaluationEvent is the terminal state of a stopped evaluation.
func stoppedEvaluationEvent(req ExecuteRequest, traceID string) StreamEvent {
	now := time.Now().UnixMilli()
	return StreamEvent{
		Type:    "evaluation_state_change",
		TraceID: traceID,
		Payload: map[string]any{
			"evaluation_state": map[string]any{
				"status": "error",
				"run_id": req.RunID,
				"error":  "Evaluation stopped",
				"timestamps": map[string]any{
					"finished_at": now,
					"stopped_at":  now,
				},
			},
		},
	}
}

// selectEvaluationEntries materializes the workflow's Entry node dataset
// and slices it according to evaluate_on. Mirrors execute_evaluation.py's
// branch on event.evaluate_on (full / test / train / specific). The
// train/test split is intentionally simpler than Python's
// sklearn.train_test_split — we deterministic-slice by index in order
// instead of shuffling. The Studio "Evaluate" button defaults to "full"
// which is the dogfood path; "test"/"train" come from saved dataset
// configs, "specific" from re-running a single row from the results
// table.
func selectEvaluationEntries(wf *dsl.Workflow, evaluateOn string, datasetEntry *int) ([]map[string]any, error) {
	if wf == nil {
		return nil, fmt.Errorf("evaluation: nil workflow")
	}
	var entryNode *dsl.Node
	for i := range wf.Nodes {
		if wf.Nodes[i].Type == dsl.ComponentEntry {
			entryNode = &wf.Nodes[i]
			break
		}
	}
	if entryNode == nil {
		return nil, fmt.Errorf("evaluation: workflow has no entry node")
	}
	if entryNode.Data.Dataset == nil || entryNode.Data.Dataset.Inline == nil {
		// Studio's dataset materializer (modules/workflow/process/src/
		// services/studio-dataset-materializer.service.ts) is supposed to inline saved
		// datasets server-side before posting the event to nlpgo. If
		// we end up here it means the inlining was skipped (an older
		// server version, or the bypass-when-all branch that broke
		// 3.2.0 prod for a 3.2.0 customer). Surface the *actionable*
		// path — pointing at the TS helper — rather than blaming the
		// user for "remote datasets not supported".
		return nil, fmt.Errorf("evaluation: entry node has no inline dataset — Studio's loadDatasets() must inline saved datasets before forwarding to the Go engine; check modules/workflow/process/src/services/studio-dataset-materializer.service.ts")
	}
	rows, err := dataset.Materialize(entryNode.Data.Dataset.Inline)
	if err != nil {
		return nil, fmt.Errorf("evaluation: materialize dataset: %w", err)
	}
	if len(rows) == 0 {
		return nil, nil
	}
	mode := evaluateOn
	if mode == "" {
		mode = "full"
	}
	switch mode {
	case "full":
		return rows, nil
	case "test", "train":
		// train/test split — Python uses sklearn.train_test_split with
		// shuffle gated on `seed >= 0` (langwatch_nlp/studio/execute/
		// execute_evaluation.py:108-111). We mirror that: when the
		// entry node's seed is unset or <0, slice in order; otherwise
		// shuffle with that seed before slicing so train/test rows
		// match Python's selection for the same dataset+seed.
		train, test := splitTrainTest(rows, entryNode.Data.TrainSize, entryNode.Data.TestSize, entryNode.Data.Seed)
		if mode == "train" {
			return train, nil
		}
		return test, nil
	case "specific":
		if datasetEntry == nil {
			return nil, fmt.Errorf("evaluation: dataset_entry required for evaluate_on=specific")
		}
		idx := *datasetEntry
		if idx < 0 || idx >= len(rows) {
			return nil, fmt.Errorf("evaluation: dataset_entry %d out of range [0,%d)", idx, len(rows))
		}
		return []map[string]any{rows[idx]}, nil
	default:
		return nil, fmt.Errorf("evaluation: invalid evaluate_on %q (expected full/test/train/specific)", mode)
	}
}

// splitTrainTest divides rows into train/test slices, mirroring
// Python's sklearn.train_test_split call shape from
// langwatch_nlp/studio/execute/execute_evaluation.py:
//   - When trainSize/testSize are < 1 they are treated as fractions of
//     the row count; otherwise absolute row counts.
//   - When seed >= 0, rows are shuffled (deterministically) BEFORE
//     slicing — matching Python's `shuffle=(seed >= 0), random_state=
//     seed` argument. When seed is nil or <0, rows stay in dataset
//     order so deterministic test re-runs aren't disrupted.
//   - testSize is now honored: if the user configures a smaller test
//     fraction than `1 - trainSize`, the test slice is truncated to
//     that count rather than getting the full complement.
//   - Empty inputs / nil sizes default to a 50/50 split.
func splitTrainTest(rows []map[string]any, trainSize, testSize *float64, seed *int) (train, test []map[string]any) {
	if len(rows) == 0 {
		return nil, nil
	}
	n := len(rows)
	// Optional shuffle (Python parity). The shuffle copies rows so
	// the caller's slice is preserved — important because the engine
	// also reads dataset.records elsewhere for the materialized run.
	working := rows
	if seed != nil && *seed >= 0 {
		rng := newDeterministicRand(int64(*seed))
		shuffled := make([]map[string]any, n)
		copy(shuffled, working)
		// Fisher–Yates with a deterministic RNG.
		for i := n - 1; i > 0; i-- {
			j := rng.Intn(i + 1)
			shuffled[i], shuffled[j] = shuffled[j], shuffled[i]
		}
		working = shuffled
	}
	tr := 0.5
	if trainSize != nil {
		tr = *trainSize
	}
	var trainN int
	if tr <= 0 {
		trainN = 0
	} else if tr <= 1 {
		trainN = int(float64(n) * tr)
	} else {
		trainN = int(tr)
	}
	if trainN > n {
		trainN = n
	}
	if trainN < 0 {
		trainN = 0
	}
	train = working[:trainN]
	rest := working[trainN:]
	// Honor explicit testSize when set: when testSize < remaining
	// length, truncate so the user's request is respected. The Python
	// path passes both sizes to sklearn which can produce a subset on
	// either side; mirror that here.
	if testSize != nil {
		ts := *testSize
		var testN int
		if ts <= 0 {
			testN = 0
		} else if ts <= 1 {
			testN = int(float64(n) * ts)
		} else {
			testN = int(ts)
		}
		if testN < 0 {
			testN = 0
		}
		if testN > len(rest) {
			testN = len(rest)
		}
		return train, rest[:testN]
	}
	return train, rest
}

// evaluationProgressEvent emits an evaluation_state_change carrying the
// current progress + total counts. Studio's reducer renders the progress
// bar and partial results from these (modules/workflow/browser/src/ui/
// sections/optimization_studio/use-post-event.tsx case
// "evaluation_state_change"). Without these
// the UI stays at "Waiting for evaluation results" until the success
// event lands at the very end.
func evaluationProgressEvent(req ExecuteRequest, traceID string, progress, total int, started time.Time) StreamEvent {
	return StreamEvent{
		Type:    "evaluation_state_change",
		TraceID: traceID,
		Payload: map[string]any{
			"evaluation_state": map[string]any{
				"status":   "running",
				"run_id":   req.RunID,
				"progress": progress,
				"total":    total,
				"timestamps": map[string]any{
					"started_at": started.UnixMilli(),
				},
			},
		},
	}
}

// addRowUsage puts the provider usage of one evaluated row's LLM nodes on the
// progress event that row produced. The evaluation stream carries no per-node
// events, so this is the only place the control plane sees those tokens and
// writes them to the spend ledger (ADR-193). One row, one progress event, so
// each row's usage crosses the wire once.
func addRowUsage(ev StreamEvent, res *ExecuteResult) {
	usage := nodeUsages(res)
	if len(usage) > 0 {
		ev.Payload["usage"] = usage
	}
}

// nodeUsages lists every node of a finished run that reported token metrics,
// sorted by node id, each with the run's trace id.
func nodeUsages(res *ExecuteResult) []map[string]any {
	if res == nil {
		return nil
	}
	ids := make([]string, 0, len(res.Nodes))
	for id, ns := range res.Nodes {
		if ns != nil && ns.Metrics != nil {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	usage := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		entry := map[string]any{
			"node_id":  id,
			"trace_id": res.TraceID,
			"metrics":  res.Nodes[id].Metrics,
		}
		if d := res.Nodes[id].DurationMS; d > 0 {
			entry["duration_ms"] = d
		}
		usage = append(usage, entry)
	}
	return usage
}
