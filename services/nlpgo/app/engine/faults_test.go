package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"syscall"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/llmexecutor"
	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/dataset"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/evaluatorblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/dsl"
)

// statusFailingLLM fails every call with an error exposing an upstream HTTP
// status, mirroring the llmexecutor.GatewayHTTPError duck type.
type statusFailingLLM struct{ err error }

func (f *statusFailingLLM) Execute(context.Context, app.LLMRequest) (*app.LLMResponse, error) {
	return nil, f.err
}
func (f *statusFailingLLM) ExecuteStream(context.Context, app.LLMRequest) (app.StreamIterator, error) {
	return nil, f.err
}

type statusErr struct {
	msg    string
	status int
}

func (e *statusErr) Error() string       { return e.msg }
func (e *statusErr) HTTPStatusCode() int { return e.status }

func signatureWorkflow() *dsl.Workflow {
	return &dsl.Workflow{
		WorkflowID: "wf_faults",
		APIKey:     "k",
		Nodes: []dsl.Node{
			{ID: "entry", Type: dsl.ComponentEntry},
			{ID: "sig", Type: dsl.ComponentSignature, Data: dsl.Component{
				Parameters: []dsl.Field{
					{Identifier: "llm", Type: dsl.FieldTypeLLM, Value: json.RawMessage(`{"model":"openai/gpt-5-mini"}`)},
				},
				Inputs:  []dsl.Field{{Identifier: "q", Type: "str"}},
				Outputs: []dsl.Field{{Identifier: "answer", Type: "str"}},
			}},
		},
		Edges: []dsl.Edge{
			{Source: "entry", SourceHandle: "outputs.q", Target: "sig", TargetHandle: "inputs.q"},
		},
	}
}

func executeWithObservedLogs(t *testing.T, llmErr error) (*ExecuteResult, *observer.ObservedLogs) {
	t.Helper()
	core, logs := observer.New(zapcore.DebugLevel)
	ctx := clog.Set(context.Background(), zap.New(core))
	eng := New(Options{LLM: &statusFailingLLM{err: llmErr}})
	res, err := eng.Execute(ctx, ExecuteRequest{
		Workflow: signatureWorkflow(),
		Inputs:   map[string]any{"q": "hi"},
		TraceID:  "trace_faults",
	})
	require.NoError(t, err)
	return res, logs
}

func singleNodeFailureLog(t *testing.T, logs *observer.ObservedLogs) observer.LoggedEntry {
	t.Helper()
	entries := logs.FilterMessage("workflow_node_failed").All()
	require.Len(t, entries, 1)
	return entries[0]
}

// @scenario "A failed node is logged with its node and error identity"
func TestFailedNodeIsLoggedWithIdentity(t *testing.T) {
	res, logs := executeWithObservedLogs(t, &statusErr{msg: "boom upstream", status: 503})
	require.Equal(t, "error", res.Status)

	entry := singleNodeFailureLog(t, logs)
	fields := entry.ContextMap()
	assert.Equal(t, "sig", fields["node_id"])
	assert.Equal(t, string(dsl.ComponentSignature), fields["node_type"])
	assert.Equal(t, "llm_error", fields["error_type"])
	assert.Equal(t, "openai", fields["provider"])
	assert.Equal(t, "gpt-5-mini", fields["model"])
	assert.Equal(t, int64(503), fields["upstream_status"])
	assert.Contains(t, res.Error.Message, "boom upstream", "the author still reads the provider's sentence")
}

// promptMarker is short on purpose: no length of private text is safe to log.
const promptMarker = "zq7marka"

// @scenario "A failed node's log line never holds what the node was given"
func TestFailedNodeLineNeverHoldsThePrompt(t *testing.T) {
	refusal := &llmexecutor.GatewayHTTPError{
		StatusCode: 400, Provider: "openai",
		Body: []byte(`{"error":{"message":"temperature is wrong for ` + promptMarker +
			`","type":"invalid_request_error","code":"bad_value"}}`),
	}
	core, logs := observer.New(zapcore.DebugLevel)
	eng := New(Options{LLM: &statusFailingLLM{err: fmt.Errorf("gateway: %w", refusal)}})
	res, err := eng.Execute(clog.Set(context.Background(), zap.New(core)), ExecuteRequest{
		Workflow: signatureWorkflow(), Inputs: map[string]any{"q": promptMarker},
	})
	require.NoError(t, err)

	fields := singleNodeFailureLog(t, logs).ContextMap()
	assert.NotContains(t, fmt.Sprint(fields), promptMarker)
	assert.Equal(t, int64(400), fields["upstream_status"])
	assert.Equal(t, "openai", fields["provider"])
	assert.Equal(t, "gpt-5-mini", fields["model"])
	assert.Equal(t, "bad_value", fields["provider_error_code"])
	assert.Equal(t, "invalid_request_error", fields["provider_error_type"])
	assert.Equal(t, []any{"temperature"}, fields["provider_named_params"])

	answer, err := json.Marshal(res.Error)
	require.NoError(t, err)
	assert.JSONEq(t, `{"node_id":"sig","type":"llm_error","upstream_status":400,"message":"gateway: openai: temperature is wrong for `+
		promptMarker+`"}`, string(answer), "the author's error is unchanged")
}

// @scenario "A failed node's log line never holds what the node was given"
func TestFailedNodeLineKeepsTheFactsOfEveryKind(t *testing.T) {
	_, badCell := dataset.Materialize(&dsl.DatasetInline{
		Records:     map[string][]any{"age": {promptMarker}},
		ColumnTypes: []dsl.DatasetColumn{{Name: "age", Type: dsl.FieldTypeInt}},
	})
	require.ErrorContains(t, badCell, promptMarker)
	exited := &codeblock.Error{
		Type: codeblock.RunnerErrorType, Message: "exit status 1: " + promptMarker, Exit: "exit status 1",
	}
	failed := func(kind string, err error) *NodeError {
		return causedBy(err, &NodeError{Type: kind, Message: err.Error()})
	}
	cases := map[string]struct {
		err   *NodeError
		cause string
	}{
		"a code block that raises": {
			nodeErrorFromCodeBlock(&codeblock.Error{Type: "ValueError", Message: promptMarker}), "ValueError",
		},
		"a code block that names its exception": {
			nodeErrorFromCodeBlock(&codeblock.Error{Type: promptMarker, Message: "boom"}), "another exception class",
		},
		"a code block that exits with no result": {nodeErrorFromCodeBlock(exited), "exit status 1"},
		"a dataset cell that does not fit its type": {
			failed("invalid_dataset", badCell), fmt.Sprintf("%d characters", len(badCell.Error())),
		},
		"an evaluator's answer": {
			failed("evaluator_error", &evaluatorblock.HTTPError{
				StatusCode: 422, URL: "http://app/evaluate", Body: `{"error":"bad_input","message":"` + promptMarker + `"}`,
			}),
			"answered 422",
		},
		"a workflow's answer that is not JSON": {
			failed("agent_workflow_error", fmt.Errorf("agentblock: parse response: %w (body=%q)", io.ErrUnexpectedEOF, promptMarker)),
			"unexpected EOF",
		},
		"a connection": {
			failed("evaluator_error", fmt.Errorf("dial %s: %w", promptMarker, syscall.ECONNREFUSED)), "connection refused",
		},
		"a message of its own": {&NodeError{Type: "http_error", Message: "no answer from https://acme.test/?q=" + promptMarker}, ""},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			core, logs := observer.New(zapcore.DebugLevel)
			logNodeFailure(clog.Set(context.Background(), zap.New(core)), &dsl.Node{ID: "n", Type: dsl.ComponentCode}, tc.err)
			fields := singleNodeFailureLog(t, logs).ContextMap()
			assert.NotContains(t, fmt.Sprint(fields), promptMarker)
			assert.Equal(t, tc.err.Type, fields["error_type"])
			assert.Equal(t, int64(len(tc.err.Message)), fields["message_length"])
			if tc.cause != "" {
				assert.Contains(t, fields["cause"], tc.cause)
			}
		})
	}
}

// @scenario "An LLM call rejected by the provider carries the upstream status"
func TestLLMRejectionCarriesUpstreamStatusAndFault(t *testing.T) {
	res, logs := executeWithObservedLogs(t, &statusErr{msg: "credit balance too low", status: 402})
	require.Equal(t, "error", res.Status)
	require.NotNil(t, res.Error)
	assert.Equal(t, 402, res.Error.Status, "upstream status must thread into the NodeError")

	entry := singleNodeFailureLog(t, logs)
	assert.Equal(t, zapcore.InfoLevel, entry.Level, "a 4xx rejection is on the customer")
	fields := entry.ContextMap()
	assert.Equal(t, "customer", fields["fault"])
	assert.Equal(t, int64(402), fields["upstream_status"])

	// And a 5xx is on the provider, at warn.
	_, logs5 := executeWithObservedLogs(t, &statusErr{msg: "upstream exploded", status: 502})
	entry5 := singleNodeFailureLog(t, logs5)
	assert.Equal(t, zapcore.WarnLevel, entry5.Level)
	assert.Equal(t, "provider", entry5.ContextMap()["fault"])
}

// @scenario "An engine bug is logged as a platform fault"
func TestEngineBugClassifiesAsPlatformFault(t *testing.T) {
	assert.Equal(t, faultPlatform, classifyNodeFault(&NodeError{Type: "engine_error", Message: "nil deref"}))
	assert.Equal(t, faultPlatform, classifyNodeFault(&NodeError{Type: "llm_executor_unavailable"}))
	assert.Equal(t, zapcore.ErrorLevel, faultPlatform.level())

	// Customer-shaped inputs stay off the pager.
	assert.Equal(t, faultCustomer, classifyNodeFault(&NodeError{Type: "invalid_dataset"}))
	assert.Equal(t, faultCustomer, classifyNodeFault(&NodeError{Type: "code_runner_error"}))
	// LLM-dependent failures without a status default to provider.
	assert.Equal(t, faultProvider, classifyNodeFault(&NodeError{Type: "evaluator_error"}))
}

// @scenario "A run refused for lack of room is logged as a capacity fault"
func TestBusyRunnerClassifiesAsCapacityFault(t *testing.T) {
	assert.Equal(t, faultCapacity, classifyNodeFault(&NodeError{Type: "code_runner_busy"}))
	assert.Equal(t, zapcore.WarnLevel, faultCapacity.level())
	assert.Equal(t, zapcore.InfoLevel, classifyNodeFault(&NodeError{Type: "context_canceled"}).level())
}

func TestLLMFailureTextIsTheSentenceARefusalCarries(t *testing.T) {
	refusal := herr.NewLight(context.Background(), "bad_request", herr.M{
		"message": "This server does not allow it.", "reason": "base_url rejected",
	})
	assert.Equal(t, "This server does not allow it.", llmFailureText(fmt.Errorf("dispatch: %w", refusal)))
	assert.Equal(t, "timed out", llmFailureText(errors.New("timed out")))
}
