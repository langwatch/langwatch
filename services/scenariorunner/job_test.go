package scenariorunner

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const simulationJobJSON = `{
  "context": {"projectId": "project_1", "scenarioId": "scen_1", "setId": "set_1", "batchRunId": "batch_1"},
  "scenario": {"id": "scen_1", "name": "Greets", "situation": "A user says hi", "criteria": ["says hello"], "labels": ["smoke", "a,b"], "maxTurns": 3},
  "parameters": {"tier": "gold", "seats": 3, "trial": true},
  "scenarioRunId": "scenariorun_1",
  "adapterData": {"type": "http", "agentId": "agent_1", "url": "https://agent.example/chat", "method": "POST", "headers": [],
    "scenarioMappings": {"question": {"type": "source", "sourceId": "scenario", "path": ["input"]}, "fixed": {"type": "value", "value": "v"}}},
  "simulatorModelParams": {"model": "openai/gpt-5-mini", "api_key": "sk-sim"},
  "judgeModelParams": {"model": "openai/gpt-5", "api_key": "sk-judge"},
  "nlpServiceUrl": "http://nlp:5561",
  "executeSyncRoute": {"mode": "relay", "relayBaseUrl": "https://app.example"},
  "target": {"type": "http", "referenceId": "agent_1"},
  "traceWaitTimeoutMs": 12000
}`

// @scenario "A simulation job is read with its mappings and parameters in order"
func TestParseJobReadsASimulation(t *testing.T) {
	job, err := ParseJob([]byte(simulationJobJSON))
	require.NoError(t, err)
	require.NotNil(t, job.Simulation)
	require.Nil(t, job.AgentTest)
	sim := job.Simulation
	assert.Equal(t, "batch_1", sim.Context.BatchRunID)
	assert.Equal(t, "A user says hi", sim.Scenario.Situation)
	assert.Equal(t, 3, *sim.Scenario.MaxTurns)
	assert.Equal(t, "http", sim.AdapterData.Type)
	assert.Equal(t, []string{"question", "fixed"}, sim.AdapterData.HTTP.ScenarioMappings.Keys, "mappings keep the job's order")
	assert.Equal(t, []string{"tier", "seats", "trial"}, sim.Parameters.Keys(), "parameters keep the job's order")
	assert.Equal(t, "openai/gpt-5", sim.JudgeModelParams.Model())
	assert.Equal(t, "relay", sim.ExecuteSyncRoute.Mode)
}

// @scenario "An agent-test turn job is read"
func TestParseJobReadsAnAgentTestTurn(t *testing.T) {
	job, err := ParseJob([]byte(`{"kind":"agent-test-turn","adapterData":{"type":"connected","agentId":"a","endpoint":"https://app.example","timeoutMs":5000},
		"executeSyncRoute":{"mode":"direct","nlpServiceUrl":"http://nlp"},"message":"hi","timeoutMs":30000,"nlpTimeouts":{}}`))
	require.NoError(t, err)
	require.NotNil(t, job.AgentTest)
	assert.Equal(t, "hi", job.AgentTest.Message)
	assert.Equal(t, 5000, job.AgentTest.AdapterData.Connected.TimeoutMs)
	assert.Equal(t, 0, job.AgentTest.Parameters.Len(), "absent parameters read as none")
}

// @scenario "A job the runner cannot read fails with the Node child's prefix"
func TestParseJobRefusals(t *testing.T) {
	cases := []struct {
		name string
		job  string
		want string
	}{
		{"not JSON", `{"context":`, "Failed to parse job data: "},
		{"missing required fields", `{"context":{"projectId":"p"},"scenario":{},"adapterData":{"type":"http"},"nlpServiceUrl":"x","target":{}}`,
			"context.scenarioId: Required"},
		{"no model for the simulator or judge", `{"context":{"projectId":"p","scenarioId":"s","setId":"x","batchRunId":"b"},
			"scenario":{"id":"s","name":"n","situation":"x","criteria":[],"labels":[]},
			"adapterData":{"type":"connected","agentId":"a","endpoint":"e","timeoutMs":1},"nlpServiceUrl":"x","target":{"type":"connected","referenceId":"a"}}`,
			"No model params for the user simulator, and no modelParams to fall back to"},
		{"unknown target type", `{"context":{"projectId":"p","scenarioId":"s","setId":"x","batchRunId":"b"},
			"scenario":{"id":"s","name":"n","situation":"x","criteria":[],"labels":[]},"modelParams":{"model":"m"},
			"adapterData":{"type":"fax"},"nlpServiceUrl":"x","target":{"type":"http","referenceId":"a"}}`,
			`unknown target type "fax"`},
		{"agent test turn without a deadline", `{"kind":"agent-test-turn","adapterData":{"type":"http"},"executeSyncRoute":{"mode":"direct"},"message":"m","nlpTimeouts":{}}`,
			"timeoutMs: Required"},
		{"a reserved parameter name", `{"kind":"agent-test-turn","adapterData":{"type":"connected","agentId":"a","endpoint":"e","timeoutMs":1},
			"executeSyncRoute":{"mode":"direct"},"message":"m","timeoutMs":5,"nlpTimeouts":{},"parameters":{"constructor":"x"}}`,
			"parameters.constructor"},
		{"a parameter named __proto__", `{"kind":"agent-test-turn","adapterData":{"type":"connected","agentId":"a","endpoint":"e","timeoutMs":1},
			"executeSyncRoute":{"mode":"direct"},"message":"m","timeoutMs":5,"nlpTimeouts":{},"parameters":{"__proto__":"x"}}`,
			"parameters.__proto__"},
		{"a reserved field inside a value", `{"kind":"agent-test-turn","adapterData":{"type":"connected","agentId":"a","endpoint":"e","timeoutMs":1},
			"executeSyncRoute":{"mode":"direct"},"message":"m","timeoutMs":5,"nlpTimeouts":{},"parameters":{"customers":[{"prototype":1}]}}`,
			"A field inside a parameter value cannot be named prototype"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseJob([]byte(tc.job))
			require.ErrorContains(t, err, "Failed to parse job data: ")
			require.ErrorContains(t, err, tc.want)
		})
	}
}

// @scenario "A red team job fails on the Go runner instead of passing"
func TestParseJobRefusesARedTeamScenario(t *testing.T) {
	job := strings.Replace(simulationJobJSON, `"maxTurns": 3}`, `"maxTurns": 3, "kind": "red_team"}`, 1)
	require.NotEqual(t, simulationJobJSON, job)
	_, err := ParseJob([]byte(job))
	require.ErrorContains(t, err, "Failed to parse job data: ")
	require.ErrorContains(t, err, "red team scenarios run only on the Node scenario child")
}

func TestParseJobReadsAStandardKind(t *testing.T) {
	job := strings.Replace(simulationJobJSON, `"maxTurns": 3}`, `"maxTurns": 3, "kind": "standard"}`, 1)
	parsed, err := ParseJob([]byte(job))
	require.NoError(t, err)
	assert.Equal(t, "standard", parsed.Simulation.Scenario.Kind)
}

func TestParseJobAcceptsAScriptedRunWithoutModels(t *testing.T) {
	job, err := ParseJob([]byte(`{"context":{"projectId":"p","scenarioId":"s","setId":"x","batchRunId":"b"},
		"scenario":{"id":"s","name":"n","situation":"x","criteria":[],"labels":[]},
		"adapterData":{"type":"connected","agentId":"a","endpoint":"e","timeoutMs":1},"nlpServiceUrl":"x",
		"target":{"type":"connected","referenceId":"a"},"script":{"kind":"agent_test","userMessage":"hello"}}`))
	require.NoError(t, err)
	assert.Equal(t, "hello", job.Simulation.Script.UserMessage)
}

// @scenario "A parameter value can be any JSON object or list"
func TestParseJobKeepsObjectAndListParameters(t *testing.T) {
	job := strings.Replace(simulationJobJSON,
		`"parameters": {"tier": "gold", "seats": 3, "trial": true}`,
		`"parameters": {"project": {}, "customers": [{"name": "Anna"}], "ids": [1, 2], "grid": [[1], [null]]}`, 1)
	require.NotEqual(t, simulationJobJSON, job)

	parsed, err := ParseJob([]byte(job))

	require.NoError(t, err)
	assert.Equal(t, []string{"project", "customers", "ids", "grid"}, parsed.Simulation.Parameters.Keys())
}

// @scenario "A value nested more than 32 levels deep is refused before it is read"
func TestParseJobRefusesAValueNestedPast32Levels(t *testing.T) {
	job := func(levels int) string {
		nested := strings.Repeat(`{"a": `, levels-1) + `{}` + strings.Repeat(`}`, levels-1)
		return strings.Replace(simulationJobJSON,
			`"parameters": {"tier": "gold", "seats": 3, "trial": true}`,
			`"parameters": {"note": "{[\"{[", "project": `+nested+`}`, 1)
	}

	_, err := ParseJob([]byte(job(32)))
	require.NoError(t, err, "32 levels, with brackets inside a string that do not count")

	// 5,000 stays under encoding/json's own depth limit for the whole job.
	for _, levels := range []int{33, 5_000} {
		_, err = ParseJob([]byte(job(levels)))
		require.ErrorContains(t, err, "A parameter value nests at most 32 levels of objects and lists")
	}
}

// @scenario "All parameter values together are capped at 64 KiB"
func TestParseJobCapsParametersAt64KiB(t *testing.T) {
	entity := `{"notes": "` + strings.Repeat("x", 4000) + `"}`
	withCustomers := func(n int) string {
		return strings.Replace(simulationJobJSON,
			`"parameters": {"tier": "gold", "seats": 3, "trial": true}`,
			`"parameters": {"customers": [`+strings.TrimSuffix(strings.Repeat(entity+",", n), ",")+`]}`, 1)
	}

	_, err := ParseJob([]byte(withCustomers(8)))
	require.NoError(t, err, "a record over the old 16 KiB cap and under 64 KiB is read")

	_, err = ParseJob([]byte(withCustomers(17)))
	require.ErrorContains(t, err, "Parameter values are limited to 65536 bytes in total")
}

func TestParseJobReadsThePrivateEndpointsHeaders(t *testing.T) {
	want := map[string]string{"X-LangWatch-Private-Endpoints": "signed-envelope", "X-LangWatch-Project-Id": "project_1"}
	headers := `"privateEndpointsHeaders": {"X-LangWatch-Private-Endpoints": "signed-envelope", "X-LangWatch-Project-Id": "project_1"}`

	sim, err := ParseJob([]byte(strings.Replace(simulationJobJSON, `"traceWaitTimeoutMs": 12000`, `"traceWaitTimeoutMs": 12000, `+headers, 1)))
	require.NoError(t, err)
	assert.Equal(t, want, sim.Simulation.PrivateEndpointsHeaders)

	turn, err := ParseJob([]byte(`{"kind":"agent-test-turn","adapterData":{"type":"workflow","workflow":{}},
		"executeSyncRoute":{"mode":"direct","nlpServiceUrl":"http://nlp"},"message":"hi","timeoutMs":30000,"nlpTimeouts":{},` + headers + `}`))
	require.NoError(t, err)
	assert.Equal(t, want, turn.AgentTest.PrivateEndpointsHeaders)

	plain, err := ParseJob([]byte(simulationJobJSON))
	require.NoError(t, err)
	assert.Empty(t, plain.Simulation.PrivateEndpointsHeaders, "absent when the organization bound none")
}
