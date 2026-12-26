package engine

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/agentblock"
	"github.com/langwatch/langwatch/services/nlpgo/app/engine/dsl"
)

// runNodeAnsweredBy runs a workflow whose only node calls another workflow,
// while LangWatch answers that call with answer.
func runNodeAnsweredBy(t *testing.T, node dsl.Node, answer string) *ExecuteResult {
	t.Helper()
	langwatch := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(langwatch.Close)
	eng := New(Options{
		AgentWorkflow:    agentblock.NewWorkflowRunner(agentblock.WorkflowRunnerOptions{}),
		LangWatchBaseURL: langwatch.URL,
	})
	res, err := eng.Execute(context.Background(), ExecuteRequest{
		Workflow: &dsl.Workflow{WorkflowID: "workflow_parent", APIKey: "k", Nodes: []dsl.Node{
			{ID: "entry", Type: dsl.ComponentEntry},
			node,
		}},
		NodeID: node.ID,
	})
	require.NoError(t, err)
	require.NotNil(t, res.Error)
	return res
}

// @scenario "A workflow node whose workflow got no turn is busy too"
func TestChildRun_KeepsItsBusyCause(t *testing.T) {
	childID := "workflow_child"
	nodes := map[string]dsl.Node{
		"custom_workflow_error": {ID: "child", Type: dsl.ComponentCustom, Data: dsl.Component{WorkflowID: &childID}},
		"agent_workflow_error": {ID: "child", Type: dsl.ComponentAgent, Data: dsl.Component{Parameters: []dsl.Field{
			{Identifier: "agent_type", Type: dsl.FieldTypeStr, Value: json.RawMessage(`"workflow"`)},
			{Identifier: "workflow_id", Type: dsl.FieldTypeStr, Value: json.RawMessage(`"workflow_child"`)},
		}}},
	}
	for otherwise, node := range nodes {
		t.Run(otherwise, func(t *testing.T) {
			busy := runNodeAnsweredBy(t, node,
				`{"status":"error","error":{"type":"code_runner_busy","message":"no free slot"}}`)
			assert.Equal(t, "code_runner_busy", busy.Error.Type)
			assert.Equal(t, faultCapacity, classifyNodeFault(busy.Error))

			quoted := runNodeAnsweredBy(t, node,
				`{"status":"error","error":{"type":"code_runner_error","message":"code_runner_busy"}}`)
			assert.Equal(t, otherwise, quoted.Error.Type)
		})
	}
}
