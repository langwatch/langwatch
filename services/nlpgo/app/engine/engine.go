// Package engine orchestrates a workflow execution: it takes a parsed
// Workflow, plans the DAG, and dispatches each node to the right block
// executor with the resolved upstream inputs. Layers run sequentially;
// nodes within a layer run concurrently (one goroutine each).
//
// See _shared/contract.md §6 + specs/nlp-go/engine.feature.
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/oklog/ulid/v2"
	"go.opentelemetry.io/otel/trace"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/pkg/logsafe"
	"github.com/langwatch/langwatch/sdks/go/prompts"
	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/agentblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/blocktimeout"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/dataset"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/evaluatorblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/dsl"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/planner"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/template"
	"github.com/langwatch/langwatch/services/nlpgo/app/jsonanswer"
)

// Engine wires the per-block executors together. It's the unit the
// HTTP handler invokes per /go/studio/execute_sync request.
type Engine struct {
	http             *httpblock.Executor
	attachments      *attachmentFetcher
	code             *codeblock.Executor
	llm              app.LLMClient
	evaluator        *evaluatorblock.Executor
	agentWorkflow    *agentblock.WorkflowRunner
	langwatchBaseURL string
	logger           Logger
	evalRuns         *sync.Map // run id -> *evaluationRun in this process; shared by forRun copies
}

// Logger is the minimal logger interface the engine needs. Any *zap.Logger
// satisfies it; tests can pass a noop.
type Logger interface {
	Info(msg string, keysAndValues ...any)
	Warn(msg string, keysAndValues ...any)
	Error(msg string, keysAndValues ...any)
}

// Options configures an Engine.
type Options struct {
	HTTP *httpblock.Executor
	// SSRF mirrors the HTTP block's destination policy so remote prompt
	// attachments are fetched under the same private/loopback/metadata ban.
	SSRF             httpblock.SSRFOptions
	Code             *codeblock.Executor
	LLM              app.LLMClient
	Evaluator        *evaluatorblock.Executor
	AgentWorkflow    *agentblock.WorkflowRunner
	LangWatchBaseURL string // base URL for evaluator + agent-workflow callbacks (e.g. https://app.langwatch.ai)
	Logger           Logger
}

// New builds an Engine.
func New(opts Options) *Engine {
	if opts.Logger == nil {
		opts.Logger = noopLogger{}
	}
	return &Engine{
		http:             opts.HTTP,
		attachments:      newAttachmentFetcher(opts.SSRF),
		code:             opts.Code,
		llm:              opts.LLM,
		evaluator:        opts.Evaluator,
		agentWorkflow:    opts.AgentWorkflow,
		langwatchBaseURL: strings.TrimRight(opts.LangWatchBaseURL, "/"),
		logger:           opts.Logger,
		evalRuns:         &sync.Map{},
	}
}

// ExecuteRequest is what the handler hands to the engine per call.
type ExecuteRequest struct {
	Workflow *dsl.Workflow
	// Inputs, if non-nil, provide either entry-node outputs (for
	// execute_flow / execute_evaluation, when NodeID is empty) or the
	// target node's manual inputs (for execute_component, when NodeID
	// names that target). The Studio "Run with manual input" flow
	// types into a node's input panel and clicks Execute → the
	// values land here keyed by input identifier.
	Inputs    map[string]any
	Origin    string
	TraceID   string
	ProjectID string
	// ThreadID groups related Studio runs into a single conversation
	// in the LangWatch trace UI. Mirrors langwatch_nlp's
	// `ExecuteComponentPayload.thread_id` (commit ac986cc3c). Plumbed
	// through to outbound HTTP calls (evaluator + agent-workflow) as
	// the `X-LangWatch-Thread-Id` header so the receiving services can
	// stamp it onto the spans they emit.
	ThreadID string
	// NodeID, when non-empty, signals the Studio execute_component
	// flow: Inputs are the user-typed values for the named node, fed
	// in directly (bypassing edge-based resolution). Empty means
	// execute_flow / execute_evaluation, where Inputs are entry-node
	// outputs and propagate via edges. Mirrors Python's
	// `ExecuteComponentPayload.node_id` (langwatch_nlp/studio/app.py).
	NodeID string
	// UntilNodeID, when non-empty, scopes the run to the backward
	// dependency path of the named node — the Studio "Run until here"
	// flow (Nodes.tsx wires Play → startWorkflowExecution({untilNodeId})).
	// Mirrors Python's `ExecuteFlowPayload.until_node_id` consumed by
	// `find_path_until_node` in studio/parser.py. Disconnected siblings
	// + everything downstream of the target are trimmed from the plan.
	UntilNodeID string
	// Type is the StudioClientEvent discriminator. Routes the engine
	// between the parallel state-event families Studio's reducer
	// expects (`execution_state_change` for execute_flow,
	// `evaluation_state_change` for execute_evaluation). Empty defaults
	// to execute_flow shape — the legacy behavior for flat-payload
	// callers (tests + curl) that predate the type field.
	Type string
	// RunID is the evaluation run identifier from execute_evaluation's
	// payload. Stamped on evaluation_state_change events so Studio's
	// useEvaluationExecution reducer can match streamed updates to the
	// run it dispatched.
	RunID string
	// WorkflowVersionID identifies the workflow version associated with
	// this evaluation run. Forwarded on the batch/log_results POST so
	// the experiment dashboard can pin results to the version.
	WorkflowVersionID string
	// EvaluateOn selects the dataset slice ("full"/"test"/"train"/
	// "specific"). Empty falls back to "full" — the default the Studio
	// Evaluate button sends.
	EvaluateOn string
	// DatasetEntry is the row index for evaluate_on="specific" (single-row
	// re-runs from the evaluation results table).
	DatasetEntry *int
	// MaxAttachmentBytes is the per-file attachment limit this run fetches
	// under, as the application resolved it for the organization. Zero or
	// negative means app.DefaultMaxAttachmentBytes, and a larger value is
	// clamped to app.MaxAttachmentBytesCeiling (app.ResolveMaxAttachmentBytes).
	// Forwarded to nested workflow and evaluator calls as the
	// X-LangWatch-Max-Attachment-Bytes header so they keep the same limit.
	MaxAttachmentBytes int64
}

// ExecuteResult is what the engine returns. It mirrors the Python
// `done` event payload so the handler can serialize it directly.
type ExecuteResult struct {
	TraceID    string                `json:"trace_id"`
	Status     string                `json:"status"` // success | error
	Result     map[string]any        `json:"result,omitempty"`
	Nodes      map[string]*NodeState `json:"nodes,omitempty"`
	TotalCost  float64               `json:"total_cost,omitempty"`
	DurationMS int64                 `json:"duration_ms,omitempty"`
	Error      *NodeError            `json:"error,omitempty"`
}

// NodeState carries the per-node execution outcome surfaced in the
// `result.nodes` field of the response and in `execution_state_change`
// SSE events.
type NodeState struct {
	ID         string         `json:"id"`
	Status     string         `json:"status"`
	Inputs     map[string]any `json:"inputs,omitempty"`
	Outputs    map[string]any `json:"outputs,omitempty"`
	Stdout     string         `json:"stdout,omitempty"`
	Stderr     string         `json:"stderr,omitempty"`
	Cost       float64        `json:"cost,omitempty"`
	Metrics    *NodeMetrics   `json:"metrics,omitempty"`
	HTTP       *NodeHTTP      `json:"http,omitempty"`
	DurationMS int64          `json:"duration_ms,omitempty"`
	Error      *NodeError     `json:"error,omitempty"`
}

// NodeHTTP is what an HTTP node saw on the wire, surfaced so whoever is
// configuring the endpoint can read its actual answer instead of guessing from
// a status code. Diagnostics only: no downstream node binds to any of it, the
// same way NodeMetrics carries an LLM node's counts without being workflow
// data.
//
// RenderedBody is the request body the engine sent after templating. It is
// safe to surface because the body template is deliberately the one field
// secrets are NOT resolved into (see runHTTP), precisely so it can be shown.
type NodeHTTP struct {
	StatusCode      int               `json:"status_code,omitempty"`
	StatusText      string            `json:"status_text,omitempty"`
	ResponseHeaders map[string]string `json:"response_headers,omitempty"`
	RenderedBody    string            `json:"rendered_body,omitempty"`
	// ResponseBody is the upstream's answer to a non-2xx, secrets redacted,
	// so the author can read the endpoint's complaint. Empty on success.
	ResponseBody string   `json:"response_body,omitempty"`
	Warnings     []string `json:"warnings,omitempty"`
}

// NodeMetrics carries an LLM node's token usage + resolved model so the
// control plane can price the call with its canonical cost table. The engine
// has no pricing data of its own, so it surfaces the raw counts rather than a
// cost figure; the consumer multiplies tokens by the model rate (the same path
// the trace-ingest collector uses), keeping a single source of truth for cost.
type NodeMetrics struct {
	PromptTokens     int `json:"prompt_tokens,omitempty"`
	CompletionTokens int `json:"completion_tokens,omitempty"`
	TotalTokens      int `json:"total_tokens,omitempty"`
	ReasoningTokens  int `json:"reasoning_tokens,omitempty"`
	// Subsets of PromptTokens; the consumer prices them at the cache rates.
	CacheReadInputTokens     int    `json:"cache_read_input_tokens,omitempty"`
	CacheCreationInputTokens int    `json:"cache_creation_input_tokens,omitempty"`
	Model                    string `json:"model,omitempty"`
}

// NodeError is the structured error attached to a failed node.
type NodeError struct {
	NodeID    string `json:"node_id,omitempty"`
	Type      string `json:"type"`
	Message   string `json:"message"`
	Traceback string `json:"traceback,omitempty"`
	Status    int    `json:"upstream_status,omitempty"`

	// cause and refusal are what the log line states in place of the message,
	// which can hold what the node was given or what its call answered.
	cause   string
	refusal logsafe.Refusal
}

// causedBy adds to a node error what its log line states of the error behind it.
func causedBy(err error, ne *NodeError) *NodeError {
	ne.cause = logsafe.Cause(err)
	var refuser logsafe.Refuser
	if errors.As(err, &refuser) {
		ne.refusal = refuser.LogRefusal()
	}
	return ne
}

// llmFailureText is what a member reads of a failed model call: the sentence a
// refusal of ours carries, else the error as it is.
func llmFailureText(err error) string {
	var handled herr.E
	if errors.As(err, &handled) {
		if message, ok := handled.Meta["message"].(string); ok && message != "" {
			return message
		}
	}
	return err.Error()
}

// codeRunnerBusyError is the error of a node whose code got no turn.
func codeRunnerBusyError() *NodeError {
	return &NodeError{
		Type:    "code_runner_busy",
		Message: "too many code blocks are running at once; try again in a moment",
	}
}

// childRunError is the error of a node that ran another workflow: busy when
// that run's code got no turn, so the caller can try again, else failed.
func childRunError(err error, failed *NodeError) *NodeError {
	var busy *agentblock.BusyError
	if errors.As(err, &busy) {
		return causedBy(err, codeRunnerBusyError())
	}
	return causedBy(err, failed)
}

// Execute runs the workflow.
func (e *Engine) Execute(ctx context.Context, req ExecuteRequest) (*ExecuteResult, error) {
	if req.Workflow == nil {
		return nil, errors.New("engine: nil workflow")
	}
	traceID := req.TraceID
	if traceID == "" {
		traceID = ulid.Make().String()
		// Write back so downstream dispatch (runEvaluator,
		// runAgentWorkflow) sees the same trace id when calling out
		// to LangWatch endpoints. Without this, server-side spans
		// for evaluator + agent runs have no correlation back to the
		// workflow execution.
		req.TraceID = traceID
	}
	plan, err := planner.New(req.Workflow, planOptionsFor(req)...)
	if err != nil {
		return nil, err
	}
	state := newRunState(req.Workflow)
	applyManualInputs(state, req)
	started := time.Now()
	// execute_component (req.NodeID set) dispatches ONLY the requested
	// node — Studio's "Run with manual input" flow on a single
	// component card. Mirrors Python's execute_component.py which
	// instantiates and invokes one materialized component, never the
	// full DAG. Pre-fix the engine walked plan.Layers regardless and
	// surfaced spurious entry/end/sibling spans in the trace
	// (rchaves callout 2026-04-29 — clicked Execute on Code, trace
	// showed entry+code+end+evaluator).
	if req.NodeID != "" {
		if _, ok := state.nodes[req.NodeID]; !ok {
			return nil, fmt.Errorf("engine: execute_component target node %q not in workflow", req.NodeID)
		}
		e.runLayer(ctx, req, plan, state, []string{req.NodeID})
		return finalize(state, traceID, started, nil), nil
	}
	for _, layer := range plan.Layers {
		if err := ctx.Err(); err != nil {
			return finalize(state, traceID, started, err), nil
		}
		e.runLayer(ctx, req, plan, state, layer)
		if state.firstError != nil {
			return finalize(state, traceID, started, nil), nil
		}
	}
	return finalize(state, traceID, started, nil), nil
}

func (e *Engine) runLayer(ctx context.Context, req ExecuteRequest, plan *planner.Plan, state *runState, layer []string) {
	var wg sync.WaitGroup
	for _, id := range layer {
		nodeID := id
		wg.Add(1)
		go func() {
			defer wg.Done()
			node := state.nodes[nodeID]
			// Branch gating: nodes behind a not-taken if/else branch are
			// never dispatched - no cost, no latency, status "skipped".
			if state.shouldSkip(nodeID) {
				state.recordState(nodeID, &NodeState{
					ID:     nodeID,
					Status: string(dsl.StatusSkipped),
				})
				return
			}
			inputs := state.resolveInputs(plan, nodeID)
			ns := &NodeState{ID: nodeID, Status: "running", Inputs: inputs}
			// Skip the span for pass-through node kinds (Entry, End,
			// PromptingTechnique) — Python doesn't emit spans for those
			// either. nodeEmitsSpan keeps the trace tree free of 0ms
			// noise rows so operators see only nodes with real work.
			nodeCtx := ctx
			var span trace.Span
			if nodeEmitsSpan(node.Type) {
				nodeCtx, span = startNodeSpan(ctx, node, req)
			}
			started := time.Now()
			outputs, derr := e.dispatch(nodeCtx, req, node, inputs, ns)
			ns.DurationMS = elapsedMS(started)
			if derr != nil {
				ns.Status = "error"
				ns.Error = derr
				ns.Error.NodeID = nodeID
				state.recordError(derr)
				logNodeFailure(nodeCtx, node, derr)
			} else {
				ns.Status = "success"
				ns.Outputs = outputs
				state.recordOutputs(nodeID, outputs)
			}
			// endNodeSpan reads ns.Outputs to stamp langwatch.output, so
			// it must run after the success branch sets it. Tracing parity
			// with Python's execute_component depends on this attribute
			// being present.
			if span != nil {
				endNodeSpan(span, ns, derr)
			}
			state.recordState(nodeID, ns)
		}()
	}
	wg.Wait()
}

// nodeRun bundles the per-execution context the sandbox-backed node runners
// need beyond the node definition itself: the resolved inputs, the state the
// run reports into, and the workflow-level values user code reads as
// namespaces (`secrets.NAME` and `params.NAME`).
type nodeRun struct {
	inputs  map[string]any
	ns      *NodeState
	secrets map[string]string
	params  map[string]any
	// sandboxAPIKey is the run-scoped credential the sandbox authenticates
	// with. Empty when the run has none.
	sandboxAPIKey string
}

// newNodeRun assembles the context for one node execution from the request
// that carries the workflow-level values.
func newNodeRun(req ExecuteRequest, inputs map[string]any, ns *NodeState) nodeRun {
	return nodeRun{
		inputs:        inputs,
		ns:            ns,
		secrets:       req.Workflow.Secrets,
		params:        req.Workflow.Params,
		sandboxAPIKey: req.Workflow.SandboxAPIKey,
	}
}

// storeOutput records what the sandbox printed, scrubbed of resolved secret
// values first. Stored stdout/stderr ride along on execution events, traces
// and logs exactly as node errors do, so a `print(secrets.TOKEN)` leaks the
// credential just as surely as an error string that echoes it. Run parameters
// are not credentials and are left intact, so an author can still print one to
// see what a run was given.
//
// The run-scoped sandbox key is scrubbed the same way. It is the one
// credential the sandbox reads from its environment, so `print(os.environ)`
// would otherwise write it into every place a stored output travels.
func (r nodeRun) storeOutput(stdout, stderr string) {
	r.ns.Stdout = redactSecrets(stdout, r.scrubbedValues())
	r.ns.Stderr = redactSecrets(stderr, r.scrubbedValues())
}

// storeError scrubs a node error the same way stored output is scrubbed.
//
// A NodeError travels the same execution events, traces and logs stdout and
// stderr travel, and the runner fills it from `str(exc)` and
// `traceback.format_exc()`. An exception raised inside a call that carries a
// credential quotes that credential, so the message and the traceback are
// scrubbed before the error leaves the node.
func (r nodeRun) storeError(err *NodeError) *NodeError {
	if err == nil {
		return nil
	}
	values := r.scrubbedValues()
	err.Message = redactSecrets(err.Message, values)
	err.Traceback = redactSecrets(err.Traceback, values)
	return err
}

// scrubbedValues is every value that must never appear in a stored output:
// the project's resolved secrets, plus the run's sandbox key.
func (r nodeRun) scrubbedValues() map[string]string {
	if r.sandboxAPIKey == "" {
		return r.secrets
	}
	values := make(map[string]string, len(r.secrets)+1)
	for name, value := range r.secrets {
		values[name] = value
	}
	values["__sandbox_api_key"] = r.sandboxAPIKey
	return values
}

// forRun returns the engine as one run sees it: the same executors, with the
// attachment fetcher carrying that run's per-file limit. The engine serves
// concurrent runs, so the limit lives on this copy and the shared engine is
// never written to.
func (e *Engine) forRun(req ExecuteRequest) *Engine {
	if e.attachments == nil {
		return e
	}
	scoped := *e
	scoped.attachments = e.attachments.withMaxBytes(req.MaxAttachmentBytes)
	return &scoped
}

// forwardedMaxAttachmentBytes is the limit a nested call made on behalf of this
// run carries: the resolved limit when the run names one, and zero (no header,
// so the nested run applies the default) when it does not.
func forwardedMaxAttachmentBytes(req ExecuteRequest) int64 {
	if req.MaxAttachmentBytes <= 0 {
		return 0
	}
	return app.ResolveMaxAttachmentBytes(req.MaxAttachmentBytes)
}

// dispatch routes a node to its executor and returns its declared
// outputs (already filtered to the node's `outputs` declaration so
// downstream nodes get exactly what the workflow author requested).
func (e *Engine) dispatch(ctx context.Context, req ExecuteRequest, node *dsl.Node, inputs map[string]any, ns *NodeState) (map[string]any, *NodeError) {
	switch node.Type {
	case dsl.ComponentEntry:
		return e.runEntry(node, req)
	case dsl.ComponentEnd:
		return inputs, nil
	case dsl.ComponentCode:
		return e.runCode(ctx, node, newNodeRun(req, inputs, ns))
	case dsl.ComponentHTTP:
		return e.runHTTP(ctx, node, inputs, ns, req.Workflow.Secrets)
	case dsl.ComponentSignature:
		return e.forRun(req).runSignature(ctx, node, inputs, ns)
	case dsl.ComponentPromptingTechnique:
		// Decorator: produces no outputs of its own; signature nodes
		// reference it via a parameter and apply it at LLM-call time.
		return map[string]any{}, nil
	case dsl.ComponentEvaluator:
		return e.runEvaluator(ctx, req, node, inputs, ns)
	case dsl.ComponentAgent:
		return e.runAgent(ctx, req, node, inputs, ns)
	case dsl.ComponentCustom:
		return e.runCustom(ctx, req, node, inputs, ns)
	case dsl.ComponentIfElse:
		return e.runIfElse(ctx, node, newNodeRun(req, inputs, ns))
	default:
		return nil, &NodeError{Type: "unsupported_node_kind", Message: "node kind not supported on Go engine: " + string(node.Type)}
	}
}

// runIfElse decides the branch and emits the two branch outputs. The
// engine's branch gating (runState.shouldSkip) reads the emitted
// booleans through the node's `outputs.true` / `outputs.false` edges
// to decide which downstream nodes to skip.
//
// Two condition languages, picked by the `condition_language`
// parameter: "liquid" (default) evaluates the `condition` parameter as
// a Liquid boolean expression over the inputs; "python" runs the
// `code` parameter through the code-block sandbox and requires its
// execute() to return True or False.
func (e *Engine) runIfElse(ctx context.Context, node *dsl.Node, run nodeRun) (map[string]any, *NodeError) {
	if paramString(node.Data.Parameters, "condition_language") == "python" {
		return e.runIfElsePython(ctx, node, run)
	}
	condition := paramString(node.Data.Parameters, "condition")
	// Coerce string inputs to their declared types first, so a dataset/form
	// "6" feeding a `float` input compares as 6 > 5, not the string "6" which
	// Liquid treats as a type mismatch and silently evaluates to false. Same
	// autoparse the python condition and code paths apply.
	result, err := template.EvaluateCondition(
		condition,
		autoparseInputs(run.inputs, node.Data.Inputs),
	)
	if err != nil {
		return nil, causedBy(err, &NodeError{Type: "invalid_condition", Message: err.Error()})
	}
	return map[string]any{"true": result, "false": !result}, nil
}

// conditionResultAdapter renames the user's execute and wraps it: the
// sandbox runner requires a dict return, while condition code promises
// a plain True/False. The wrapper enforces the bool contract loudly
// and adapts it to the runner's shape.
const conditionResultAdapter = `

__condition_execute = execute

def execute(**inputs):
    result = __condition_execute(**inputs)
    if not isinstance(result, bool):
        raise TypeError(
            "condition code must return True or False, got "
            + type(result).__name__
        )
    return {"result": result}
`

// nodeErrorFromCodeBlock normalises a code-runner failure onto a NodeError code
// the client knows.
//
// codeblock.Error.Type is an OPEN set: it is whatever Python exception class the
// customer's code raised, plus the two types the runner synthesizes. Forwarding
// it verbatim put a `ValueError` on the wire as if it were one of our codes, so
// the client had no copy for it and fell through to a generic failure — and
// nothing failed to compile, because a forwarded value is invisible to the code
// generator. Every path here lands on a code that exists: the timeout has its
// own, and everything else is the code runner reporting a failure, which is what
// code_runner_error means. The Python class name is not lost — it leads the
// message, where it belongs, rather than posing as a code.
//
// The synthesized types are the codeblock package's own consts rather than
// literals repeated here: the switch has no way to tell a renamed discriminant
// from a customer exception, so a rename on the producing side used to send the
// timeout down `default` and reclassify it as code_runner_error, with nothing
// failing to compile and no test going red.
func nodeErrorFromCodeBlock(err *codeblock.Error) *NodeError {
	switch err.NotStarted {
	case codeblock.NotStartedBusy:
		return codeRunnerBusyError()
	case codeblock.NotStartedCanceled:
		return &NodeError{Type: "context_canceled", Message: "the run was canceled before its code started"}
	}
	switch err.Type {
	case codeblock.TimeoutType:
		return &NodeError{
			Type:      "code_block_timeout",
			Message:   "the code block ran past its time limit and was stopped",
			Traceback: err.Traceback,
		}
	case codeblock.RunnerErrorType:
		return &NodeError{
			Type:      "code_runner_error",
			Message:   err.Message,
			Traceback: err.Traceback,
			cause:     err.Exit,
		}
	default:
		return &NodeError{
			Type:      "code_runner_error",
			Message:   codeBlockMessage(err),
			Traceback: err.Traceback,
			cause:     exceptionClass(err.Type),
		}
	}
}

// pythonExceptions are the exception classes a log line names. The class is the
// customer's to choose, so any other one is not logged.
var pythonExceptions = []string{
	"ArithmeticError", "AssertionError", "AttributeError", "ConnectionError", "EOFError", "FileNotFoundError",
	"ImportError", "IndentationError", "IndexError", "JSONDecodeError", "KeyError", "MemoryError",
	"ModuleNotFoundError", "NameError", "NotImplementedError", "OSError", "OverflowError", "PermissionError",
	"RecursionError", "RuntimeError", "StopIteration", "SyntaxError", "SystemExit", "TimeoutError", "TypeError",
	"UnicodeDecodeError", "UnicodeEncodeError", "ValueError", "ZeroDivisionError",
}

func exceptionClass(name string) string {
	if slices.Contains(pythonExceptions, name) {
		return name
	}
	return "another exception class"
}

// codeBlockMessage leads with the Python exception class when the runner named
// one, so the customer still reads "ValueError: ..." even though the code on the
// wire is ours.
func codeBlockMessage(err *codeblock.Error) string {
	if err.Type == "" {
		return err.Message
	}
	return err.Type + ": " + err.Message
}

func (e *Engine) runIfElsePython(ctx context.Context, node *dsl.Node, run nodeRun) (map[string]any, *NodeError) {
	if e.code == nil {
		return nil, &NodeError{Type: "code_runner_unavailable", Message: "no code runner configured"}
	}
	code := paramString(node.Data.Parameters, "code")
	if strings.TrimSpace(code) == "" {
		return nil, &NodeError{Type: "invalid_condition", Message: "condition code is empty"}
	}
	res, err := e.code.Execute(ctx, codeblock.Request{
		Code:            code + conditionResultAdapter,
		Inputs:          autoparseInputs(run.inputs, node.Data.Inputs),
		DeclaredOutputs: []string{"result"},
		Secrets:         run.secrets,
		Params:          run.params,
	})
	if err != nil {
		return nil, run.storeError(causedBy(err, &NodeError{Type: "code_runner_error", Message: err.Error()}))
	}
	run.storeOutput(res.Stdout, res.Stderr)
	if res.Error != nil {
		return nil, run.storeError(nodeErrorFromCodeBlock(res.Error))
	}
	result, ok := res.Outputs["result"].(bool)
	if !ok {
		return nil, &NodeError{Type: "invalid_condition", Message: "condition code did not produce a boolean result"}
	}
	return map[string]any{"true": result, "false": !result}, nil
}

func (e *Engine) runEntry(node *dsl.Node, req ExecuteRequest) (map[string]any, *NodeError) {
	// An empty `inputs` map (e.g. ExecuteFlowPayload's `inputs: [{}]`)
	// means "use the workflow's dataset", not "set entry outputs to
	// the empty map". Only honor explicit non-empty inputs as a
	// dataset override.
	//
	// When NodeID is set (execute_component) the inputs belong to that
	// target node, NOT to entry — runState.resolveInputs short-circuits
	// for the target. Entry must fall through to dataset materialization
	// here so it doesn't accidentally swallow the user's per-node typing.
	if len(req.Inputs) > 0 && req.NodeID == "" {
		return req.Inputs, nil
	}
	if node.Data.Dataset == nil || node.Data.Dataset.Inline == nil {
		// Empty entry — no records, no inputs to pass downstream.
		return map[string]any{}, nil
	}
	rows, err := dataset.Materialize(node.Data.Dataset.Inline)
	if err != nil {
		return nil, causedBy(err, &NodeError{Type: "invalid_dataset", Message: err.Error()})
	}
	if node.Data.EntrySelection != nil && node.Data.EntrySelection.IsSet() {
		row, err := dataset.SelectByEntry(rows, node.Data.EntrySelection, nil)
		if err != nil {
			return nil, causedBy(err, &NodeError{Type: "invalid_dataset", Message: err.Error()})
		}
		return row, nil
	}
	if len(rows) > 0 {
		// execute_sync without entry_selection picks row 0 by default
		// (Python falls back the same way for a single-trace blocking
		// call; multi-record iteration is the SSE path's job).
		return rows[0], nil
	}
	return map[string]any{}, nil
}

func (e *Engine) runCode(ctx context.Context, node *dsl.Node, run nodeRun) (map[string]any, *NodeError) {
	if e.code == nil {
		return nil, &NodeError{Type: "code_runner_unavailable", Message: "no code runner configured"}
	}
	code := paramString(node.Data.Parameters, "code")
	declared := outputNames(node.Data.Outputs)
	res, err := e.code.Execute(ctx, codeblock.Request{
		Code:            code,
		Inputs:          autoparseInputs(run.inputs, node.Data.Inputs),
		DeclaredOutputs: declared,
		Secrets:         run.secrets,
		Params:          run.params,
		SandboxAPIKey:   run.sandboxAPIKey,
		Timeout:         nodeTimeout(node.Data.Parameters),
	})
	if err != nil {
		return nil, run.storeError(causedBy(err, &NodeError{Type: "code_runner_error", Message: err.Error()}))
	}
	run.storeOutput(res.Stdout, res.Stderr)
	if res.Error != nil {
		return nil, run.storeError(nodeErrorFromCodeBlock(res.Error))
	}
	return res.Outputs, nil
}

// nodeTimeout reads the node's `timeout_ms` parameter — the same identifier
// and units the HTTP block uses — as a duration. Missing, zero, negative and
// values too large to convert all yield 0, which the executors read as "use
// the configured default". The value is a request for a SHORTER budget only;
// the code executor clamps it to the operator's ceiling.
func nodeTimeout(params []dsl.Field) time.Duration {
	return blocktimeout.FromMillis(paramInt(params, "timeout_ms"))
}

func (e *Engine) runHTTP(ctx context.Context, node *dsl.Node, inputs map[string]any, ns *NodeState, secrets map[string]string) (map[string]any, *NodeError) {
	if e.http == nil {
		return nil, &NodeError{Type: "http_executor_unavailable", Message: "no http executor configured"}
	}
	rawURL := paramString(node.Data.Parameters, "url")
	headers := paramStringMap(node.Data.Parameters, "headers")
	auth := paramAuth(node.Data.Parameters)
	url := resolveSecretRefs(rawURL, secrets)
	// Resolve `{{ secrets.NAME }}` in the URL, headers, and auth at
	// request-build time. BodyTemplate is deliberately left unresolved:
	// it is rendered against inputs and surfaced in execution events, so
	// substituting a secret there would leak the plaintext into logs.
	req := httpblock.Request{
		URL:          url,
		Method:       paramString(node.Data.Parameters, "method"),
		BodyTemplate: paramString(node.Data.Parameters, "body_template"),
		OutputPath:   paramString(node.Data.Parameters, "output_path"),
		Headers:      resolveSecretsInMap(headers, secrets),
		Auth:         resolveAuthSecrets(auth, secrets),
		TimeoutMS:    paramInt(node.Data.Parameters, "timeout_ms"),
		Inputs:       inputs,
	}
	res, err := e.http.Execute(ctx, req)
	// Recorded before the error check: a non-2xx still carries the status and
	// headers, and that failing case is the one the author most needs to read.
	if res != nil {
		ns.HTTP = &NodeHTTP{
			StatusCode:      res.StatusCode,
			StatusText:      res.StatusText,
			ResponseHeaders: res.ResponseHeaders,
			RenderedBody:    res.RenderedBody,
			Warnings:        res.Warnings,
		}
		if res.StatusCode/100 != 2 {
			ns.HTTP.ResponseBody = redactSecrets(string(res.UpstreamBody), secrets)
		}
	}
	if err != nil {
		// Redact resolved secret values from the error message: Go HTTP
		// errors embed the request URL, so a `{{ secrets.X }}` in the
		// URL/query/headers must not leak into the stored NodeError.
		msg := redactSecrets(err.Error(), secrets)
		var ue *httpblock.UpstreamError
		if errors.As(err, &ue) {
			return nil, &NodeError{Type: "upstream_http_error", Message: msg, Status: ue.Status}
		}
		// A refused destination is its own failure, not a failure to reach one.
		// Reported as http_error it presented as "couldn't reach the agent,
		// check the URL and that the service is running" — advice that sends
		// the author to debug an endpoint which is running and was never
		// dialed. The code has copy of its own saying the address is not
		// permitted.
		if errors.Is(err, httpblock.ErrSSRFBlocked) {
			return nil, &NodeError{Type: "ssrf_blocked", Message: msg}
		}
		// The upstream answered; its reply has nothing at the output path.
		if errors.Is(err, httpblock.ErrNoMatch) {
			// The author fixes the path by reading the reply it missed.
			if ns.HTTP != nil {
				ns.HTTP.ResponseBody = redactSecrets(string(res.UpstreamBody), secrets)
			}
			return nil, &NodeError{Type: "jsonpath_no_match", Message: msg}
		}
		return nil, &NodeError{Type: "http_error", Message: msg, cause: logsafe.Cause(err)}
	}
	out := make(map[string]any, 1)
	if res.Output != nil {
		out["value"] = res.Output
	}
	if outs := outputNames(node.Data.Outputs); len(outs) == 1 && outs[0] != "value" {
		// Workflow-author chose a single output name — bind there.
		out = map[string]any{outs[0]: res.Output}
	}
	return out, nil
}

func (e *Engine) runSignature(ctx context.Context, node *dsl.Node, inputs map[string]any, ns *NodeState) (map[string]any, *NodeError) {
	if e.llm == nil {
		return nil, &NodeError{Type: "llm_executor_unavailable", Message: "LLM executor not yet wired"}
	}
	// Nodes own their LLM config (spec_version 1.5): there is no
	// workflow-level default to fall back to. The app materializes a
	// model on every llm parameter at save time and migrates legacy
	// DSLs on read, so a missing model here is stale client state —
	// fail with a clear, user-fixable error instead of dispatching an
	// empty model for the gateway to 400 on.
	llmCfg := paramLLMConfig(node.Data.Parameters)
	if llmCfg == nil || llmCfg.Model == nil || *llmCfg.Model == "" {
		return nil, &NodeError{
			NodeID:  node.ID,
			Type:    "llm_model_not_set",
			Message: "LLM node has no model selected. Open the node and choose a model.",
		}
	}
	model, provider := splitModel(*llmCfg.Model)
	// Emit the PromptApiService.get + Prompt.compile span pair when this
	// signature node is bound to a saved prompt config (configId set on
	// the DSL). Both spans inherit ctx's current span as parent so they
	// land as siblings of the LLM span emitted below — the shape the
	// trace-UI ancestor walk in findPromptReferenceInAncestors.ts
	// depends on. Saved-version: id/handle/version attrs carry the base
	// reference and draft is omitted. Inline-edited: same identity stays
	// on, plus langwatch.prompt.draft=true so the drawer can label it as
	// "(unsaved edits)".
	emitPromptSpans(ctx, node, inputs)

	// Resolve image-typed and file-typed inputs that carry a remote URL into
	// inline attachments before templating. Such a field is an explicit
	// attachment, so a URL it holds that cannot be fetched aborts the run with
	// a clear error rather than being left as text for the model to guess from.
	msgInputs := inputs
	if e.attachments != nil {
		inlined, aerr := e.attachments.inlineAttachmentInputs(ctx, node, inputs)
		if aerr != nil {
			aerr.NodeID = node.ID
			return nil, aerr
		}
		msgInputs = inlined
	}

	// Re-shape any template-interpolated attachment data URLs into multimodal
	// content parts so the model receives real pictures, recordings and
	// documents, not base64 text.
	messages := splitMessagesWithAttachments(buildMessages(node, msgInputs))
	// Fetch any remote attachment URLs (http/https) referenced in the messages
	// and deliver them as content the model can open. A failed fetch aborts the
	// run with a clear, user-facing error instead of a broken provider request.
	if e.attachments != nil {
		fetched, aerr := e.attachments.rewrite(ctx, messages)
		if aerr != nil {
			aerr.NodeID = node.ID
			return nil, aerr
		}
		messages = fetched
	}
	req := app.LLMRequest{
		Model:    model,
		Provider: provider,
		Messages: messages,
	}
	if llmCfg != nil {
		req.Temperature = llmCfg.Temperature
		req.MaxTokens = llmCfg.MaxTokens
		req.TopP = llmCfg.TopP
		if llmCfg.Reasoning != nil {
			req.ReasoningEffort = *llmCfg.Reasoning
		}
		req.LiteLLMParams = make(map[string]any, len(llmCfg.LiteLLMParams))
		for k, v := range llmCfg.LiteLLMParams {
			req.LiteLLMParams[k] = v
		}
	}
	// Wire structured-output response_format when the signature has
	// either a json_schema-typed output OR multiple outputs that need
	// field separation. The Python path does the equivalent via DSPy's
	// `_get_structured_outputs_response_format` (template_adapter.py).
	useStructured := signatureNeedsStructuredOutput(node.Data.Outputs)
	if useStructured {
		schemaName := node.ID + "Outputs"
		if node.Data.Name != nil && *node.Data.Name != "" {
			schemaName = *node.Data.Name + "Outputs"
		}
		req.ResponseFormat = composeSignatureResponseFormat(sanitizeSchemaName(schemaName), node.Data.Outputs)
	}
	// Trace a redacted copy: the model gets the full fetched bytes (req.Messages),
	// but the span's langwatch.input must not store the base64 attachment payload.
	llmCtx, llmSpan := startLLMSpan(ctx, model, provider, messagesForTracing(messages))
	resp, err := e.llm.Execute(llmCtx, req)
	endLLMSpan(llmSpan, resp, err)
	if err != nil {
		ne := causedBy(err, &NodeError{Type: "llm_error", Message: llmFailureText(err)})
		ne.refusal.Model = model
		if ne.refusal.Provider == "" {
			ne.refusal.Provider = provider
		}
		// Thread the upstream HTTP status through for fault attribution
		// (4xx = caller's key/credits/request, 5xx = provider failure).
		// Duck-typed so the engine doesn't import the gateway adapter.
		var hs interface{ HTTPStatusCode() int }
		if errors.As(err, &hs) {
			ne.Status = hs.HTTPStatusCode()
		}
		return nil, ne
	}
	// Surface token usage + model so the control plane can price the call.
	// The engine carries no cost table; it reports the raw counts and lets the
	// consumer apply the model rate (the gateway returns no cost on this path).
	// Use the provider/model form (matching the cost table keys + the LLM span
	// name) so the consumer's model-cost lookup hits the right entry.
	if u := resp.Usage; u.TotalTokens > 0 || u.PromptTokens > 0 || u.CompletionTokens > 0 ||
		u.CacheReadInputTokens > 0 || u.CacheCreationInputTokens > 0 {
		metricsModel := modelID(model, provider)
		ns.Metrics = &NodeMetrics{
			PromptTokens:     u.PromptTokens,
			CompletionTokens: u.CompletionTokens,
			TotalTokens:      u.TotalTokens,
			ReasoningTokens:  u.ReasoningTokens,

			CacheReadInputTokens:     u.CacheReadInputTokens,
			CacheCreationInputTokens: u.CacheCreationInputTokens,
			Model:                    metricsModel,
		}
	}
	if useStructured {
		out, warnings := extractSignatureOutputs(resp.Content, node.Data.Outputs)
		// Surface parse-and-split warnings (malformed JSON,
		// missing fields) at warn level so operators see when a
		// signature node received a partial/malformed structured
		// response — silently dropping these would have downstream
		// nodes consuming nil/empty values with no signal.
		for _, w := range warnings {
			e.logger.Warn(w, "node_id", node.ID)
		}
		return out, nil
	}
	out := make(map[string]any, len(outputNames(node.Data.Outputs)))
	for _, name := range outputNames(node.Data.Outputs) {
		out[name] = resp.Content
	}
	return out, nil
}

// signatureNeedsStructuredOutput returns true when the engine should
// ask the LLM for a JSON-shaped response and parse it across one or
// more typed outputs.
//
// Python parity — langwatch_nlp/langwatch_nlp/studio/dspy/template_
// adapter.py:228-232 `_use_text_only_completion`: text-only iff there
// are zero outputs OR a single output whose annotation is `str`.
// Everything else (single bool, single float, single json_schema, OR
// 2+ outputs) needs response_format on the LLM request so the model
// returns a parseable JSON object the engine can coerce back into the
// declared field types.
//
// Earlier revision (PR #4062 baseline) only triggered structured
// outputs for json_schema-typed OR 2+ outputs. That missed single
// `bool` / `float` outputs entirely: the engine sent no response_format,
// the LLM replied with prose, and engine.go's fallback shoved that prose
// into a typed slot as a raw string — manifesting as a blank chat bubble
// in the playground (rchaves dogfood 2026-05-16) because the TS output-
// formatter silently rejects type-mismatched values.
func signatureNeedsStructuredOutput(outputs []dsl.Field) bool {
	if len(outputs) == 0 {
		return false
	}
	for _, f := range outputs {
		if f.Type != dsl.FieldTypeStr {
			return true
		}
	}
	// All outputs are `str`: when there's exactly one, use the text-
	// only fast path (Python's _use_text_only_completion). When there
	// are multiple `str` outputs, we still need structured output —
	// otherwise the same response text would be assigned to every
	// declared output, losing signal.
	return len(outputs) >= 2
}

// sanitizeSchemaName normalizes a string to OpenAI's
// response_format.json_schema.name pattern ^[a-zA-Z0-9_-]{1,64}$.
// Disallowed characters become underscores; an empty/all-illegal
// result falls back to "Outputs"; the result is truncated to 64
// chars. Mirrors Python's behavior implicitly: DSPy generates a
// Pydantic class name from the node, and Pydantic rejects illegal
// identifier chars before they reach the LLM. Without this, node
// names like "LLM Call" or models with "." (e.g. "gpt-5.2") cause
// OpenAI to reject the request with `Invalid 'response_format.
// json_schema.name': string does not match pattern '^[a-zA-Z0-9_-]+$'`.
func sanitizeSchemaName(name string) string {
	if name == "" {
		return "Outputs"
	}
	var b strings.Builder
	b.Grow(len(name))
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z',
			r >= 'A' && r <= 'Z',
			r >= '0' && r <= '9',
			r == '_', r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	out := b.String()
	if strings.Trim(out, "_") == "" {
		return "Outputs"
	}
	if len(out) > 64 {
		out = out[:64]
	}
	return out
}

// composeSignatureResponseFormat builds the OpenAI-style response_format
// covering every declared output of a signature node. Each output is a
// property on a single root object — json_schema-typed outputs use the
// customer-provided schema verbatim, scalar types map to their JSON
// Schema equivalent.
func composeSignatureResponseFormat(name string, outputs []dsl.Field) *app.ResponseFormat {
	properties := make(map[string]any, len(outputs))
	required := make([]string, 0, len(outputs))
	for _, f := range outputs {
		properties[f.Identifier] = jsonSchemaForField(f)
		required = append(required, f.Identifier)
	}
	return &app.ResponseFormat{
		Type: "json_schema",
		JSONSchema: map[string]any{
			"name":   name,
			"strict": true,
			"schema": map[string]any{
				"type":                 "object",
				"properties":           properties,
				"required":             required,
				"additionalProperties": false,
			},
		},
	}
}

// jsonSchemaForField returns the JSON Schema fragment for one signature
// output field. json_schema-typed fields use the schema the workflow
// author attached; scalar field types fall back to a minimal type-only
// schema sufficient for the LLM provider to constrain its reply.
func jsonSchemaForField(f dsl.Field) map[string]any {
	if f.Type == dsl.FieldTypeJSONSchema && len(f.JSONSchema) > 0 {
		return f.JSONSchema
	}
	switch f.Type {
	case dsl.FieldTypeInt:
		return map[string]any{"type": "integer"}
	case dsl.FieldTypeFloat:
		return map[string]any{"type": "number"}
	case dsl.FieldTypeBool:
		return map[string]any{"type": "boolean"}
	case dsl.FieldTypeList,
		dsl.FieldTypeListStr,
		dsl.FieldTypeListFloat,
		dsl.FieldTypeListInt,
		dsl.FieldTypeListBool:
		return map[string]any{"type": "array"}
	case dsl.FieldTypeDict:
		return map[string]any{"type": "object"}
	default:
		return map[string]any{"type": "string"}
	}
}

// extractSignatureOutputs splits a structured LLM response across the
// signature node's declared outputs. Expects a JSON object whose
// properties match the output identifiers. On parse failure falls back
// to assigning the raw content to the first output so the workflow at
// least gets *something* — same defensive posture as the http block's
// non-JSON fallback.
func extractSignatureOutputs(content string, outputs []dsl.Field) (map[string]any, []string) {
	out := make(map[string]any, len(outputs))

	parsed, ok := jsonanswer.Object(content)
	if !ok {
		// The completion wasn't a JSON object even after stripping a
		// markdown ```json fence and extracting the first balanced {...}.
		// Preserve the raw text in the first declared field so the
		// response isn't lost, and warn so operators see the malformed
		// structured response.
		if len(outputs) > 0 {
			out[outputs[0].Identifier] = content
		}
		return out, []string{"signature: structured response did not parse as a JSON object"}
	}

	var warnings []string
	for _, f := range outputs {
		if v, ok := parsed[f.Identifier]; ok {
			out[f.Identifier] = v
		} else {
			warnings = append(warnings, fmt.Sprintf("signature: missing %q in structured response", f.Identifier))
		}
	}
	return out, warnings
}

// runEvaluator dispatches an evaluator node to the LangWatch evaluator
// HTTP endpoint via the evaluatorblock executor. Mirrors
// langwatch_nlp/.../evaluators/langwatch.py LangWatchEvaluator.forward —
// the evaluator slug + settings + name come from the node parameters,
// the data dict from upstream inputs.
func (e *Engine) runEvaluator(ctx context.Context, req ExecuteRequest, node *dsl.Node, inputs map[string]any, ns *NodeState) (map[string]any, *NodeError) {
	if e.evaluator == nil {
		return nil, &NodeError{Type: "evaluator_executor_unavailable", Message: "evaluator executor not configured"}
	}
	if e.langwatchBaseURL == "" {
		return nil, &NodeError{Type: "evaluator_unconfigured", Message: "LangWatchBaseURL is required to call the evaluator API"}
	}
	if req.Workflow == nil || req.Workflow.APIKey == "" {
		return nil, &NodeError{Type: "evaluator_unauthorized", Message: "workflow.api_key is required for evaluator dispatch"}
	}

	// Evaluator slug lives on the typed `data.evaluator` field in the
	// canonical Studio shape (modules/workflow/contract/src/
	// studio-workflow.ts → `evaluator?: EvaluatorTypes | "custom/<id>" |
	// "evaluators/<id>"`).
	// Older workflows may have stuffed it into parameters[]; honor both
	// so existing user workflows keep evaluating.
	slug := ""
	if node.Data.Evaluator != nil {
		slug = *node.Data.Evaluator
	}
	if slug == "" {
		slug = paramString(node.Data.Parameters, "evaluator")
	}
	if slug == "" {
		return nil, &NodeError{Type: "evaluator_missing_slug", Message: "evaluator parameter is required (e.g. langevals/exact_match)"}
	}

	res, err := e.evaluator.Execute(ctx, evaluatorblock.Request{
		BaseURL:            e.langwatchBaseURL,
		APIKey:             req.Workflow.APIKey,
		EvaluatorSlug:      slug,
		Name:               paramString(node.Data.Parameters, "name"),
		Settings:           evaluatorSettings(node.Data.Parameters),
		Data:               inputs,
		TraceID:            req.TraceID,
		Origin:             req.Origin,
		ThreadID:           req.ThreadID,
		MaxAttachmentBytes: forwardedMaxAttachmentBytes(req),
	})
	if err != nil {
		return nil, causedBy(err, &NodeError{Type: "evaluator_error", Message: err.Error()})
	}

	// Surface the full result on the node state for the SSE consumer +
	// final result panel. The Studio expects the same field names the
	// Python EvaluationResultWithMetadata produces.
	out := map[string]any{
		"status":  res.Status,
		"details": res.Details,
	}
	// The failure's hint names its cause, so a reader never matches the message's text.
	if res.Status == "error" && res.Hint != "" {
		out["hint"] = res.Hint
	}
	if res.Score != nil {
		out["score"] = *res.Score
	}
	if res.Passed != nil {
		out["passed"] = *res.Passed
	}
	if res.Label != "" {
		out["label"] = res.Label
	}
	if res.Cost != nil {
		out["cost"] = map[string]any{
			"currency": res.Cost.Currency,
			"amount":   res.Cost.Amount,
		}
		ns.Cost = res.Cost.Amount
	}

	// The evaluator node may declare a subset of its VALUE outputs (e.g. a
	// workflow that only wires `passed`). Restrict those to the declared
	// set, but ALWAYS surface the EvaluationResultWithMetadata envelope
	// (status / details / hint / cost) regardless of what the node declares.
	//
	// The envelope is evaluation metadata, not workflow data: the Studio
	// result panel, the experiments-v3 SSE consumer (resultMapper reads
	// outputs.details for the reasoning) and the batch reporter
	// (evaluation.go reads outputs.details) all expect it unconditionally.
	// Python's end_component_event surfaced the full result dict and never
	// filtered, so dropping `details` here was a silent NLP→Go migration
	// regression that erased the evaluator reasoning everywhere the node
	// declared only [passed, score, label].
	declared := outputNames(node.Data.Outputs)
	if len(declared) == 0 {
		return out, nil
	}
	envelopeKeys := []string{"status", "details", "hint", "cost"}
	filtered := make(map[string]any, len(declared)+len(envelopeKeys))
	for _, name := range envelopeKeys {
		if v, ok := out[name]; ok {
			filtered[name] = v
		}
	}
	for _, name := range declared {
		if v, ok := out[name]; ok {
			filtered[name] = v
		}
	}
	return filtered, nil
}

// runAgent dispatches an agent node based on its `agent_type` parameter.
// Three modes match langwatch_nlp/.../studio/parser.py "agent" branch:
//
//   - http     → reuse the HTTP-block executor with the agent's URL/method/etc.
//   - code     → reuse the code-block executor with the agent's `code`.
//   - workflow → call the LangWatch app's /api/workflows/<id>[/<version>]/run
//     via the agentblock.WorkflowRunner.
func (e *Engine) runAgent(ctx context.Context, req ExecuteRequest, node *dsl.Node, inputs map[string]any, ns *NodeState) (map[string]any, *NodeError) {
	agentType := paramString(node.Data.Parameters, "agent_type")
	switch agentType {
	case "http":
		return e.runHTTP(ctx, node, inputs, ns, req.Workflow.Secrets)
	case "code":
		return e.runCode(ctx, node, newNodeRun(req, inputs, ns))
	case "workflow":
		return e.runAgentWorkflow(ctx, req, node, inputs, ns)
	case "":
		return nil, &NodeError{Type: "agent_missing_type", Message: "agent_type parameter is required (http | code | workflow)"}
	default:
		return nil, &NodeError{Type: "agent_unknown_type", Message: "unknown agent_type: " + agentType}
	}
}

// runAgentWorkflow handles agent_type=workflow: POST to the LangWatch
// app's /api/workflows/<id>[/<version>]/run with the resolved inputs.
func (e *Engine) runAgentWorkflow(ctx context.Context, req ExecuteRequest, node *dsl.Node, inputs map[string]any, ns *NodeState) (map[string]any, *NodeError) {
	if e.agentWorkflow == nil {
		return nil, &NodeError{Type: "agent_workflow_executor_unavailable", Message: "agent workflow runner not configured"}
	}
	if e.langwatchBaseURL == "" {
		return nil, &NodeError{Type: "agent_unconfigured", Message: "LangWatchBaseURL is required to call workflow agents"}
	}
	if req.Workflow == nil || req.Workflow.APIKey == "" {
		return nil, &NodeError{Type: "agent_unauthorized", Message: "workflow.api_key is required for agent workflow dispatch"}
	}

	workflowID := paramString(node.Data.Parameters, "workflow_id")
	if workflowID == "" {
		return nil, &NodeError{Type: "agent_missing_workflow_id", Message: "workflow_id parameter is required for agent_type=workflow"}
	}

	res, err := e.agentWorkflow.Execute(ctx, agentblock.WorkflowRunRequest{
		BaseURL:            e.langwatchBaseURL,
		APIKey:             req.Workflow.APIKey,
		WorkflowID:         workflowID,
		VersionID:          paramString(node.Data.Parameters, "version_id"),
		Inputs:             inputs,
		TraceID:            req.TraceID,
		Origin:             req.Origin,
		ThreadID:           req.ThreadID,
		MaxAttachmentBytes: forwardedMaxAttachmentBytes(req),
	})
	if err != nil {
		return nil, childRunError(err, &NodeError{Type: "agent_workflow_error", Message: err.Error()})
	}

	_ = ns
	// The /run endpoint returns the workflow's output directly. If the
	// agent node declares specific output names, bind to the first one;
	// otherwise expose under "value" matching the http-block convention.
	declared := outputNames(node.Data.Outputs)
	if len(declared) == 1 {
		return map[string]any{declared[0]: res.Result}, nil
	}
	if m, ok := res.Result.(map[string]any); ok && len(declared) > 1 {
		// Workflow already returned a map — try to bind declared names.
		filtered := make(map[string]any, len(declared))
		for _, name := range declared {
			if v, ok := m[name]; ok {
				filtered[name] = v
			}
		}
		if len(filtered) > 0 {
			return filtered, nil
		}
	}
	return map[string]any{"value": res.Result}, nil
}

// runCustom dispatches a node persisted as `type: "custom"` — Studio's
// shape for a saved sub-workflow reference (NodeSelectionPanel.tsx
// drops a Custom Component drag with `type: "custom"` + `data.isCustom`
// + typed `data.workflow_id` / `data.version_id`). Functionally
// equivalent to `agent_type=workflow`, but the slug/version live on
// the typed Component fields rather than under `data.parameters[]`,
// so we read directly from `node.Data.WorkflowID` / `VersionID`.
//
// Mirrors langwatch_nlp's `CustomNode.forward` (custom_node.py:34) —
// same wire (`POST /api/workflows/<id>[/<version>]/run` with
// `do_not_trace=true`), same auth (X-Auth-Token from workflow.api_key).
// rchaves dogfood 2026-04-30 hit this on a saved workflow that had a
// `type: custom` evaluator node — pre-fix the planner blanket-rejected
// it as a retired kind even though the executor was right there in
// `agentblock.WorkflowRunner` waiting to be reused.
func (e *Engine) runCustom(ctx context.Context, req ExecuteRequest, node *dsl.Node, inputs map[string]any, ns *NodeState) (map[string]any, *NodeError) {
	if e.agentWorkflow == nil {
		return nil, &NodeError{Type: "custom_workflow_executor_unavailable", Message: "custom node runner not configured (agentblock.WorkflowRunner missing)"}
	}
	if e.langwatchBaseURL == "" {
		return nil, &NodeError{Type: "custom_unconfigured", Message: "LangWatchBaseURL is required to call custom nodes"}
	}
	if req.Workflow == nil || req.Workflow.APIKey == "" {
		return nil, &NodeError{Type: "custom_unauthorized", Message: "workflow.api_key is required for custom node dispatch"}
	}

	workflowID := ""
	if node.Data.WorkflowID != nil {
		workflowID = *node.Data.WorkflowID
	}
	// Defensive fallback: very old persisted workflows may have stuffed
	// the id into parameters[]. Honor that path so customers don't have
	// to re-save every workflow to migrate to the typed shape.
	if workflowID == "" {
		workflowID = paramString(node.Data.Parameters, "workflow_id")
	}
	if workflowID == "" {
		return nil, &NodeError{Type: "custom_missing_workflow_id", Message: "custom node requires data.workflow_id (the saved sub-workflow id)"}
	}

	versionID := ""
	if node.Data.VersionID != nil {
		versionID = *node.Data.VersionID
	}
	if versionID == "" {
		versionID = paramString(node.Data.Parameters, "version_id")
	}

	res, err := e.agentWorkflow.Execute(ctx, agentblock.WorkflowRunRequest{
		BaseURL:            e.langwatchBaseURL,
		APIKey:             req.Workflow.APIKey,
		WorkflowID:         workflowID,
		VersionID:          versionID,
		Inputs:             inputs,
		TraceID:            req.TraceID,
		Origin:             req.Origin,
		ThreadID:           req.ThreadID,
		MaxAttachmentBytes: forwardedMaxAttachmentBytes(req),
	})
	if err != nil {
		return nil, childRunError(err, &NodeError{Type: "custom_workflow_error", Message: err.Error()})
	}

	_ = ns
	declared := outputNames(node.Data.Outputs)
	if len(declared) == 1 {
		return map[string]any{declared[0]: res.Result}, nil
	}
	if m, ok := res.Result.(map[string]any); ok && len(declared) > 1 {
		filtered := make(map[string]any, len(declared))
		for _, name := range declared {
			if v, ok := m[name]; ok {
				filtered[name] = v
			}
		}
		if len(filtered) > 0 {
			return filtered, nil
		}
	}
	return map[string]any{"value": res.Result}, nil
}

// planOptionsFor translates ExecuteRequest's run-shaping fields into the
// planner's functional options. Keeps engine.go and stream.go from
// diverging on which knobs reach the planner.
func planOptionsFor(req ExecuteRequest) []planner.Option {
	var opts []planner.Option
	if req.UntilNodeID != "" {
		opts = append(opts, planner.WithUntilNode(req.UntilNodeID))
	}
	return opts
}

// applyManualInputs primes runState with the inbound execute_component
// payload's `node_id` + `inputs` so resolveInputs can short-circuit for
// the target node. Both Execute and ExecuteStream MUST call this — the
// streaming path forgot it once already (Bug 1, ash-detected via Studio
// dogfood) and the symptom (Code.__call__() missing input) was bizarre.
// Helper exists to keep that parity from drifting again.
func applyManualInputs(state *runState, req ExecuteRequest) {
	if req.NodeID == "" || len(req.Inputs) == 0 {
		return
	}
	state.manualInputsTarget = req.NodeID
	state.manualInputs = req.Inputs
}

// runState aggregates per-node outputs and tracks the first error
// observed. It is the engine's equivalent of WorkflowState.execution.
type runState struct {
	mu         sync.Mutex
	nodes      map[string]*dsl.Node
	outputs    map[string]map[string]any
	states     map[string]*NodeState
	firstError *NodeError
	endNodeID  string
	totalCost  float64
	// edgesByTarget indexes Edge entries by their target node id so
	// resolveInputs can rename outputs.<source_name> → inputs.<target_name>
	// per Studio's wire convention.
	edgesByTarget map[string][]dsl.Edge
	// manualInputsTarget + manualInputs back the Studio
	// execute_component flow: when manualInputsTarget == nodeID,
	// resolveInputs returns manualInputs directly instead of walking
	// inbound edges. Both are zero-valued for execute_flow runs.
	manualInputsTarget string
	manualInputs       map[string]any
}

func newRunState(w *dsl.Workflow) *runState {
	r := &runState{
		nodes:         make(map[string]*dsl.Node, len(w.Nodes)),
		outputs:       make(map[string]map[string]any, len(w.Nodes)),
		states:        make(map[string]*NodeState, len(w.Nodes)),
		edgesByTarget: make(map[string][]dsl.Edge, len(w.Edges)),
	}
	for i := range w.Nodes {
		n := &w.Nodes[i]
		r.nodes[n.ID] = n
		if n.Type == dsl.ComponentEnd && r.endNodeID == "" {
			r.endNodeID = n.ID
		}
	}
	for _, e := range w.Edges {
		r.edgesByTarget[e.Target] = append(r.edgesByTarget[e.Target], e)
	}
	return r
}

func (r *runState) recordOutputs(id string, outputs map[string]any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.outputs[id] = outputs
}

func (r *runState) recordState(id string, ns *NodeState) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.states[id] = ns
	r.totalCost += ns.Cost
}

func (r *runState) recordError(e *NodeError) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.firstError == nil {
		r.firstError = e
	}
}

// resolveInputs builds the input map for a node by following each
// inbound Edge from the workflow. The Edge's sourceHandle and
// targetHandle name the columns being plumbed: a typical Studio edge
// has sourceHandle="outputs.q", targetHandle="inputs.x" meaning "this
// node's input 'x' is the source node's output 'q'". We support the
// stripped form too (just "q" / "x") so workflows authored without the
// outputs./inputs. prefix still wire correctly. When an edge has no
// usable handle (rare; typically just a control-flow edge), all
// upstream outputs are merged in by their original names — preserving
// today's "all keys flow through" behavior for legacy workflows.
func (r *runState) resolveInputs(_ *planner.Plan, id string) map[string]any {
	out := map[string]any{}
	// Lock spans the entire read of r.outputs because sibling goroutines
	// in the same layer can be writing to r.outputs (recordOutputs)
	// concurrently. The previous shape (lock for edges, unlock, then
	// read r.outputs unsynchronised) tripped the race detector reliably
	// in TestPattern002_BranchingParallelSignatures — and could in
	// principle return a half-written upstream output map under load.
	r.mu.Lock()
	defer r.mu.Unlock()
	// execute_component: return the user's manual inputs verbatim for
	// the named target. Skips edge resolution entirely so a fresh-dragged
	// node with no Entry→target wiring still receives the typed values.
	// `Code.__call__()` missing-positional-arg errors traced back here.
	if id == r.manualInputsTarget && r.manualInputs != nil {
		copied := make(map[string]any, len(r.manualInputs))
		for k, v := range r.manualInputs {
			copied[k] = v
		}
		return copied
	}
	edges := r.edgesByTarget[id]
	for _, e := range edges {
		parentOut, ok := r.outputs[e.Source]
		if !ok {
			continue
		}
		srcKey := stripHandlePrefix(e.SourceHandle, "outputs.")
		tgtKey := stripHandlePrefix(e.TargetHandle, "inputs.")
		switch {
		case srcKey != "" && tgtKey != "":
			if v, exists := parentOut[srcKey]; exists {
				out[tgtKey] = v
			}
		case srcKey != "":
			if v, exists := parentOut[srcKey]; exists {
				out[srcKey] = v
			}
		case tgtKey != "":
			// No source key — bind all parent outputs under the target.
			out[tgtKey] = parentOut
		default:
			// Edge with no handles on either end: merge everything.
			for k, v := range parentOut {
				out[k] = v
			}
		}
	}
	return out
}

// shouldSkip reports whether a node must not be dispatched because it
// sits behind an if/else branch that was not taken, or because nothing
// feeding it actually ran (cascade behind a skipped/errored upstream).
//
// Rules:
//   - Inbound edges from an if/else node's branch handles
//     (outputs.true / outputs.false) are gates: grouped by source
//     if/else node, at least one branch edge per gate must have fired
//     true, else the node is skipped. Connecting BOTH handles of the
//     same gate makes the node a merge point that runs either way.
//   - Data edges from skipped or errored sources are inactive. A node
//     whose inbound edges are ALL inactive is skipped (cascade); a node
//     with at least one live data edge still runs and simply misses the
//     dead inputs (merge-at-end pattern).
func (r *runState) shouldSkip(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	// Single-node execution (Studio "run with manual input") bypasses
	// edge resolution entirely - never gate it.
	if id == r.manualInputsTarget && r.manualInputs != nil {
		return false
	}
	edges := r.edgesByTarget[id]
	if len(edges) == 0 {
		return false
	}
	branchSeen := map[string]bool{}
	branchTaken := map[string]bool{}
	anyActive := false
	for _, e := range edges {
		src := r.nodes[e.Source]
		srcState := r.states[e.Source]
		srcDead := srcState != nil &&
			(srcState.Status == "skipped" || srcState.Status == "error")
		srcKey := stripHandlePrefix(e.SourceHandle, "outputs.")
		if src != nil && src.Type == dsl.ComponentIfElse &&
			(srcKey == "true" || srcKey == "false") {
			branchSeen[e.Source] = true
			if !srcDead {
				if out, ok := r.outputs[e.Source]; ok {
					if v, isBool := out[srcKey].(bool); isBool && v {
						branchTaken[e.Source] = true
						anyActive = true
					}
				}
			}
			continue
		}
		if !srcDead {
			anyActive = true
		}
	}
	for gate := range branchSeen {
		if !branchTaken[gate] {
			return true
		}
	}
	return !anyActive
}

// stripHandlePrefix removes a leading "outputs." or "inputs." from a
// Studio edge handle. Returns the bare key. Empty input → empty output
// (signals "no handle on this edge").
func stripHandlePrefix(handle, prefix string) string {
	if handle == "" {
		return ""
	}
	if strings.HasPrefix(handle, prefix) {
		return handle[len(prefix):]
	}
	return handle
}

func finalize(state *runState, traceID string, started time.Time, ctxErr error) *ExecuteResult {
	res := &ExecuteResult{
		TraceID:    traceID,
		Nodes:      state.states,
		TotalCost:  state.totalCost,
		DurationMS: elapsedMS(started),
	}
	if ctxErr != nil {
		res.Status = "error"
		res.Error = &NodeError{Type: "context_canceled", Message: ctxErr.Error()}
		return res
	}
	if state.firstError != nil {
		res.Status = "error"
		res.Error = state.firstError
		return res
	}
	res.Status = "success"
	if state.endNodeID != "" {
		if outs, ok := state.outputs[state.endNodeID]; ok {
			res.Result = outs
		}
	}
	if res.Result == nil {
		res.Result = map[string]any{}
	}
	return res
}

// paramString reads a string parameter by identifier. Returns "" if
// missing or not a string.
func paramString(params []dsl.Field, name string) string {
	for _, p := range params {
		if p.Identifier != name {
			continue
		}
		if len(p.Value) == 0 {
			return ""
		}
		var s string
		if err := jsonUnmarshalRaw(p.Value, &s); err == nil {
			return s
		}
	}
	return ""
}

// paramInt reads a parameter as int. Accepts both raw JSON numbers
// (`30000`) and string-encoded numbers (`"30000"`) — Studio's DSL
// fixtures sometimes emit `type: "str"` for what should be `type:
// "int"` (e.g. timeout_ms in useAgentPickerFlow.ts), and a strict
// number-only unmarshal would silently drop those. Returns 0 only when
// the field is genuinely missing or unparseable.
func paramInt(params []dsl.Field, name string) int {
	for _, p := range params {
		if p.Identifier != name {
			continue
		}
		var i int
		if err := jsonUnmarshalRaw(p.Value, &i); err == nil {
			return i
		}
		var s string
		if err := jsonUnmarshalRaw(p.Value, &s); err == nil {
			if n, err := strconv.Atoi(strings.TrimSpace(s)); err == nil {
				return n
			}
		}
	}
	return 0
}

// paramAnyMap reads a parameter as map[string]any. Unlike paramStringMap,
// the values can be any JSON-decodable type — useful for evaluator
// settings like {"threshold": 0.8, "model": "openai/gpt-5-mini"}.
func paramAnyMap(params []dsl.Field, name string) map[string]any {
	for _, p := range params {
		if p.Identifier != name {
			continue
		}
		var m map[string]any
		if err := jsonUnmarshalRaw(p.Value, &m); err == nil {
			return m
		}
	}
	return nil
}

// evaluatorReservedParams are the identifiers runEvaluator reads off an
// evaluator node's parameters[] in its own right and that no evaluator
// declares as a setting of its own. Nothing else on that list is ever
// read, so everything else is one flattened setting.
//
// `name` is deliberately absent: runEvaluator reads it, but for two
// evaluators it is also a setting, so evaluatorSettings decides per node
// which of the two it is.
var evaluatorReservedParams = map[string]struct{}{
	"evaluator": {},
	"settings":  {},
}

// hasEvaluatorParam reports whether an evaluator node carries a parameter
// under this identifier, whatever its value decodes to.
func hasEvaluatorParam(params []dsl.Field, identifier string) bool {
	for _, p := range params {
		if p.Identifier == identifier {
			return true
		}
	}
	return false
}

// evaluatorNonSettingParams returns the identifiers that are not settings on
// this node: the reserved two always, plus `name` when a legacy `settings`
// dict marks the node as untouched pre-Go-port DSL, where `name` is the
// node's display name rather than a competitor evaluator's company.
func evaluatorNonSettingParams(params []dsl.Field) map[string]struct{} {
	skip := map[string]struct{}{}
	for identifier := range evaluatorReservedParams {
		skip[identifier] = struct{}{}
	}
	if hasEvaluatorParam(params, "settings") {
		skip["name"] = struct{}{}
	}
	return skip
}

// evaluatorSettings assembles the settings dict for an evaluator node.
// The Studio flattens its panel settings into one parameter per key, so
// every parameter evaluatorNonSettingParams does not exclude is a
// setting; a pre-Go-port workflow
// instead carries them under one `settings` dict, which is the base the
// flattened entries overlay. specs/studio/workflow-evaluator-inline-settings.feature
//
// `name` is the one identifier whose meaning depends on which producer
// wrote the node, so it is read from whichever one did. Both Studio
// shapes write one parameter per setting and never a `settings` dict
// (modules/workflow/contract/src/merge-local-configs.ts for a saved
// evaluator carrying panel edits, the inline panel's writeParameters for
// a bare slug), and for the two competitor evaluators one of those
// settings is the company being defended, so with no dict present a
// `name` parameter is that company and travels as a setting. A dict
// means the node is untouched pre-Go-port DSL, where the sibling `name`
// parameter is the node's display name instead, so the dict's own `name`
// stands and the parameter is left to the body field alone.
func evaluatorSettings(params []dsl.Field) map[string]any {
	skip := evaluatorNonSettingParams(params)
	settings := map[string]any{}
	for identifier, value := range paramAnyMap(params, "settings") {
		settings[identifier] = value
	}
	for _, p := range params {
		if _, skipped := skip[p.Identifier]; skipped {
			continue
		}
		var value any
		if err := jsonUnmarshalRaw(p.Value, &value); err != nil {
			continue
		}
		// A null is absent too: no evaluator's settings schema accepts
		// one, so forwarding it would refuse the whole call rather than
		// leave the stored setting standing.
		if value == nil {
			continue
		}
		settings[p.Identifier] = value
	}
	if len(settings) == 0 {
		return nil
	}
	return settings
}

// paramAny reads a parameter as an arbitrary JSON-decoded value.
// Used for the prompt-config `messages` parameter (a saved template
// message list) which buildMessages feeds through coerceChatMessages
// the same way it handles an inputs-borne list.
func paramAny(params []dsl.Field, name string) any {
	for _, p := range params {
		if p.Identifier != name {
			continue
		}
		if len(p.Value) == 0 {
			return nil
		}
		var v any
		if err := jsonUnmarshalRaw(p.Value, &v); err == nil {
			return v
		}
	}
	return nil
}

func paramStringMap(params []dsl.Field, name string) map[string]string {
	for _, p := range params {
		if p.Identifier != name {
			continue
		}
		var m map[string]string
		if err := jsonUnmarshalRaw(p.Value, &m); err == nil {
			return m
		}
	}
	return nil
}

func paramAuth(params []dsl.Field) *httpblock.Auth {
	for _, p := range params {
		if p.Identifier != "auth" {
			continue
		}
		var raw struct {
			Type     string `json:"type"`
			Token    string `json:"token"`
			Header   string `json:"header"`
			Value    string `json:"value"`
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if err := jsonUnmarshalRaw(p.Value, &raw); err != nil {
			return nil
		}
		if raw.Type == "" {
			return nil
		}
		return &httpblock.Auth{
			Type:     raw.Type,
			Token:    raw.Token,
			Header:   raw.Header,
			Value:    raw.Value,
			Username: raw.Username,
			Password: raw.Password,
		}
	}
	// Fallback: the Studio UI and the experiments builder emit auth as
	// discrete `auth_type` + `auth_token`/`auth_header`/`auth_value`/
	// `auth_username`/`auth_password` params (see HttpPropertiesPanel.tsx
	// and experiments-v3/workflowBuilder.ts), NOT a single `auth` object.
	// Honor that shape too, otherwise HTTP-block auth is silently dropped on
	// the real UI path (engine sent no Authorization header). Secret refs in
	// these values are resolved downstream by resolveAuthSecrets.
	if authType := paramString(params, "auth_type"); authType != "" && authType != "none" {
		return &httpblock.Auth{
			Type:     authType,
			Token:    paramString(params, "auth_token"),
			Header:   paramString(params, "auth_header"),
			Value:    paramString(params, "auth_value"),
			Username: paramString(params, "auth_username"),
			Password: paramString(params, "auth_password"),
		}
	}
	return nil
}

func paramLLMConfig(params []dsl.Field) *dsl.LLMConfig {
	for _, p := range params {
		if p.Identifier != "llm" || p.Type != dsl.FieldTypeLLM {
			continue
		}
		var c dsl.LLMConfig
		if err := jsonUnmarshalRaw(p.Value, &c); err != nil {
			return nil
		}
		return &c
	}
	return nil
}

func outputNames(fields []dsl.Field) []string {
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		out = append(out, f.Identifier)
	}
	return out
}

// splitModel splits "openai/gpt-5-mini" into ("gpt-5-mini", "openai").
// When no slash is present, the model is returned with empty provider
// (the translator chooses a default).
func splitModel(s string) (model, provider string) {
	idx := strings.IndexByte(s, '/')
	if idx < 0 {
		return s, ""
	}
	return s[idx+1:], s[:idx]
}

// emitPromptSpans writes the PromptApiService.get + Prompt.compile span
// pair when a signature node is bound to a saved prompt config. No-ops
// for ad-hoc / unbound signature nodes (text-in/text-out without a
// configId) so trace shapes only inherit the prompt-ancestry overhead
// when the trace-UI deep-link can actually resolve to a saved prompt.
//
// Wire-format reference: python-sdk prompt_service_tracing.py +
// prompt_tracing.py. Bound by specs/nlp-go/prompt-spans-*.feature.
func emitPromptSpans(ctx context.Context, node *dsl.Node, inputs map[string]any) {
	if node == nil || node.Data.PromptConfigID == nil {
		return
	}
	configID := *node.Data.PromptConfigID

	handle := ""
	if node.Data.PromptHandle != nil {
		handle = *node.Data.PromptHandle
	}
	versionID := ""
	versionNumber := 0
	if node.Data.VersionMetadata != nil {
		versionID = node.Data.VersionMetadata.VersionID
		versionNumber = node.Data.VersionMetadata.VersionNumber
	}
	draft := false
	if node.Data.PromptDraft != nil {
		draft = *node.Data.PromptDraft
	}

	prompts.EmitGet(ctx, prompts.GetSpec{
		PromptID:      configID,
		Handle:        handle,
		VersionNumber: versionNumber,
	})

	prompts.EmitCompile(ctx, prompts.CompileSpec{
		PromptID:      configID,
		Handle:        handle,
		VersionID:     versionID,
		VersionNumber: versionNumber,
		Variables:     filterPromptCompileVariables(inputs),
		Draft:         draft,
	})
}

// filterPromptCompileVariables strips dispatch-internal keys from the
// inputs map before they reach the Prompt.compile span. The signature
// node's `inputs` carries both user template variables (the things a
// `{{var}}` placeholder binds to) AND envelope-shape keys the engine
// uses to route conversation history — only the former belong on
// `langwatch.prompt.variables`. Surfacing the latter at the trace-UI
// resume path renders them as Variables-panel form rows ("messages =
// [object Object]"), which is the 2026-05-17 prod regression caught
// in the merged #4094 dogfood.
//
// Reserved keys mirror what buildMessages consults for conversation
// history (engine.go:1299): `messages` and `chat_messages`. Both are
// dropped here regardless of value shape — even an empty-array
// messages field is dispatch envelope, not a user variable.
func filterPromptCompileVariables(inputs map[string]any) map[string]any {
	if len(inputs) == 0 {
		return inputs
	}
	out := make(map[string]any, len(inputs))
	for k, v := range inputs {
		switch k {
		case "messages", "chat_messages":
			continue
		}
		out[k] = v
	}
	return out
}

// buildMessages constructs the OpenAI-style chat history for a
// signature node. Strategy: if the inputs include a "chat_messages"
// list use it verbatim; else fold each scalar input into a single
// user-role message so simple text-in/text-out signatures work
// without explicit chat structure.
//
// Multi-turn preservation contract (contract.md §10, regression
// cb76144a6): chat_messages must round-trip through JSON without
// losing role / content / tool_calls. A node receiving chat_messages
// from an upstream node sees them via state.recordOutputs +
// state.resolveInputs, where they are []any of map[string]any after
// going through json.Unmarshal — NOT the in-memory []app.ChatMessage
// type. We accept both shapes; the legacy `messages` key is also
// accepted for callers that pre-populate explicit history.
func buildMessages(node *dsl.Node, inputs map[string]any) []app.ChatMessage {
	// Render the system prompt from the `instructions` parameter using
	// the input variables. Mirrors langwatch_nlp's
	// dspy/template_adapter.py format(): `{% for %}` / `{% if %}` /
	// filters / `{{ var }}` all resolve here. Empty/whitespace-only
	// after rendering ⇒ no system message (Python drops it too —
	// template_adapter.py:170).
	system := ""
	if instr := paramString(node.Data.Parameters, "instructions"); instr != "" {
		system, _ = template.RenderFull(instr, inputs)
	}

	// Resolve the conversation history. Priority:
	//  1. inputs["chat_messages"] / inputs["messages"] — the node→node
	//     pipeline shape and the prompt-playground execute_component
	//     shape (PromptStudioAdapter sends the saved template messages
	//     + live turns under inputs.messages).
	//  2. the node's `messages` PARAMETER — the saved prompt-config
	//     template list, used when no inputs-borne history is present.
	var history []app.ChatMessage
	if msgs := coerceChatMessages(inputs["chat_messages"]); msgs != nil {
		history = msgs
	} else if msgs := coerceChatMessages(inputs["messages"]); msgs != nil {
		history = msgs
	} else if msgs := coerceChatMessages(paramAny(node.Data.Parameters, "messages")); msgs != nil {
		history = msgs
	}

	if history != nil {
		// Python parity (template_adapter.py:166-191): prepend the
		// rendered system, render EACH message's string content with
		// the input variables, then drop any message whose content is
		// empty after rendering. The empty-drop is the load-bearing
		// step — an unfilled `{{input}}` template turn renders to ""
		// and is removed, so it is NOT duplicated alongside the real
		// user turn (the 2026-05-14 prompt-playground regression).
		out := make([]app.ChatMessage, 0, len(history)+1)
		if strings.TrimSpace(system) != "" {
			out = append(out, app.ChatMessage{Role: "system", Content: system})
		}
		for _, m := range history {
			if s, ok := m.Content.(string); ok {
				rendered, _ := template.RenderFull(s, inputs)
				m.Content = rendered
				// Mirrors _filter_empty_content_messages: a turn whose
				// text content is empty after rendering is dropped —
				// UNLESS it carries tool_calls (an assistant turn that
				// only requests a tool legitimately has empty content).
				if strings.TrimSpace(rendered) == "" && len(m.ToolCalls) == 0 {
					continue
				}
			}
			out = append(out, m)
		}
		return out
	}

	// No explicit history: fold scalar inputs into a single user turn
	// (text-in / text-out signatures). composeUserPrompt is NOT
	// template-rendered — it is the raw upstream input, matching the
	// Python parity expectation that interpolation applies to
	// instructions + template messages, not the live user prompt.
	if strings.TrimSpace(system) != "" {
		return []app.ChatMessage{
			{Role: "system", Content: system},
			{Role: "user", Content: composeUserPrompt(inputs)},
		}
	}
	return []app.ChatMessage{{Role: "user", Content: composeUserPrompt(inputs)}}
}

// coerceChatMessages accepts the three shapes a chat-history value can
// arrive in and returns it as []app.ChatMessage. Returns nil when the
// value is anything else (so the caller can fall through to the next
// branch).
//
// Shape 1: []app.ChatMessage — literal Go value, used by in-process
// callers (mostly tests).
//
// Shape 2: []any of map[string]any — JSON-unmarshalled form. tool_calls
// arrive as []any of map[string]any too; we preserve them verbatim on
// the message struct's ToolCalls field so the gateway sees the same
// structured tool-call list the upstream model emitted.
//
// Shape 3: string of a JSON-encoded list — the TS adapter
// (resolve-field-mappings.ts:71) JSON-stringifies any non-string field
// value before crossing into the NLP service. A signature node
// declared with a `str`-typed `messages` input therefore receives the
// chat history as `"[{\"role\":...}]"`. Pre-fix the string was
// formatted as a single user-turn JSON blob and multi-turn context
// was silently lost — see Python regression cb76144a6 (the same shape
// issue _coerce_for_liquid covers on the Python side). The string is
// only treated as chat history when every parsed element looks like a
// {role, ...} message; non-history JSON strings (numeric arrays,
// non-message objects, etc.) fall through untouched.
func coerceChatMessages(v any) []app.ChatMessage {
	switch x := v.(type) {
	case []app.ChatMessage:
		return x
	case []any:
		return coerceChatMessageList(x)
	case string:
		stripped := strings.TrimLeft(x, " \t\r\n")
		if !strings.HasPrefix(stripped, "[") {
			return nil
		}
		var parsed []any
		if err := json.Unmarshal([]byte(x), &parsed); err != nil {
			return nil
		}
		// Only treat the parsed list as a chat history when every entry
		// is a map carrying a "role" key. Avoids false positives like
		// `[1,2,3]` or `[{"name":"item"}]` being mistaken for messages.
		for _, e := range parsed {
			m, ok := e.(map[string]any)
			if !ok {
				return nil
			}
			if _, hasRole := m["role"].(string); !hasRole {
				return nil
			}
		}
		return coerceChatMessageList(parsed)
	}
	return nil
}

// coerceChatMessageList builds the typed chat-message slice from a
// JSON-unmarshalled []any. Shared between the direct-list path
// (shape 2) and the JSON-string path (shape 3) so the two stay in
// lockstep.
func coerceChatMessageList(x []any) []app.ChatMessage {
	if len(x) == 0 {
		return nil
	}
	out := make([]app.ChatMessage, 0, len(x))
	for _, m := range x {
		mm, ok := m.(map[string]any)
		if !ok {
			continue
		}
		role, _ := mm["role"].(string)
		msg := app.ChatMessage{Role: role, Content: mm["content"]}
		if name, ok := mm["name"].(string); ok {
			msg.Name = name
		}
		if tcid, ok := mm["tool_call_id"].(string); ok {
			msg.ToolCallID = tcid
		}
		if rawTC, ok := mm["tool_calls"].([]any); ok && len(rawTC) > 0 {
			msg.ToolCalls = coerceToolCalls(rawTC)
		}
		out = append(out, msg)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// coerceToolCalls converts the JSON-unmarshalled []any slice into a
// typed []app.ToolCall, preserving the function name + raw arguments
// JSON. The arguments map is kept as-is so the gateway sees the same
// bytes the upstream model emitted (canonical JSON, no re-encoding).
func coerceToolCalls(raw []any) []app.ToolCall {
	out := make([]app.ToolCall, 0, len(raw))
	for _, r := range raw {
		rm, ok := r.(map[string]any)
		if !ok {
			continue
		}
		tc := app.ToolCall{}
		if id, ok := rm["id"].(string); ok {
			tc.ID = id
		}
		if typ, ok := rm["type"].(string); ok {
			tc.Type = typ
		}
		if fn, ok := rm["function"].(map[string]any); ok {
			tc.Function = fn
		}
		out = append(out, tc)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func composeUserPrompt(inputs map[string]any) string {
	if s, ok := inputs["question"].(string); ok {
		return s
	}
	if s, ok := inputs["prompt"].(string); ok {
		return s
	}
	if s, ok := inputs["input"].(string); ok {
		return s
	}
	// Fallback: render the inputs map as JSON-ish text so the LLM at
	// least sees something. Caller can override by setting "instructions".
	// Sort keys so the same input map produces the same prompt every
	// run — Go map iteration is randomized and a non-deterministic
	// system prompt breaks both replay and provider response caching.
	keys := make([]string, 0, len(inputs))
	for k := range inputs {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		fmt.Fprintf(&b, "%s: %v\n", k, inputs[k])
	}
	return strings.TrimSpace(b.String())
}

func jsonUnmarshalRaw(raw []byte, v any) error {
	if len(raw) == 0 {
		return errors.New("empty raw value")
	}
	return jsonUnmarshalCompat(raw, v)
}

type noopLogger struct{}

func (noopLogger) Info(string, ...any)  {}
func (noopLogger) Warn(string, ...any)  {}
func (noopLogger) Error(string, ...any) {}
