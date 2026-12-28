package targets

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/services/scenariorunner/egress"
	"github.com/langwatch/langwatch/services/scenariorunner/internal/jsjson"
)

func openHTTP() HTTPDoer {
	return egress.NewClient(egress.ClientOptions{Validator: egress.NewValidator(egress.Policy{}, nil)})
}

func userTurn(thread, text string) Turn {
	m := []Message{{Role: "user", Content: text}}
	return Turn{ThreadID: thread, Messages: m, NewMessages: m}
}

func ptr[T any](v T) *T { return &v }

func TestHTTPAgentSendsTheDefaultBodyAndHoldsTheSession(t *testing.T) {
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(raw))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"text":"ok","state":{"step":2}}`))
	}))
	defer srv.Close()
	agent := NewHTTPAgent(HTTPAgentOptions{
		Config: HTTPAgentData{URL: srv.URL + "/?s={{ session.step }}", Method: "post", OutputPath: ptr("$.text"), SessionPath: ptr("$.state")},
		HTTP:   openHTTP(),
	})

	first, err := agent.Call(context.Background(), userTurn("t1", "hi"))
	require.NoError(t, err)
	assert.Equal(t, "ok", first)
	wantBody := `{"messages":[{"role":"user","content":"hi"}]}`
	assert.Equal(t, wantBody, bodies[0], "the default body is JSON.stringify({ messages })")
	held, _ := agent.sessions.of("t1")
	assert.Equal(t, `{"step":2}`, jsjson.Stringify(held))
}

func TestHTTPAgentRefusesAURLWhoseHostTheSessionChose(t *testing.T) {
	agent := NewHTTPAgent(HTTPAgentOptions{Config: HTTPAgentData{URL: "https://{{ session }}/x", Method: "POST"}, HTTP: openHTTP()})
	require.NoError(t, agent.sessions.store("t", "evil.example"))

	_, err := agent.Call(context.Background(), userTurn("t", "hi"))
	require.ErrorContains(t, err, "the session of the agent cannot decide the host the turn is sent to")
}

// @scenario "A log line names an outbound address by its origin"
func TestHTTPAgentLogsItsAddressByOrigin(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusUnauthorized} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) }))
		core, logs := observer.New(zap.DebugLevel)
		agent := NewHTTPAgent(HTTPAgentOptions{
			Config: HTTPAgentData{URL: srv.URL + "/hooks/zq7marka?key=zq7marka", Method: "POST"},
			HTTP:   openHTTP(),
			Logger: zap.New(core),
		})

		_, _ = agent.Call(context.Background(), userTurn("t", "hi"))
		srv.Close()

		require.Len(t, logs.All(), 1)
		assert.Equal(t, srv.URL, logs.All()[0].ContextMap()["url"])
	}
}

type answeringDoer struct {
	resp *egress.Response
	err  error
}

func (d answeringDoer) Do(context.Context, egress.Request) (*egress.Response, error) {
	return d.resp, d.err
}

// @scenario "A secret in the host of the address is scrubbed from the request log line"
func TestHTTPAgentScrubsASecretInTheHostOfItsLoggedAddress(t *testing.T) {
	for name, answer := range map[string]answeringDoer{
		"works":           {resp: &egress.Response{Status: http.StatusOK, Header: http.Header{}}},
		"is refused":      {resp: &egress.Response{Status: http.StatusServiceUnavailable, Header: http.Header{}}},
		"does not arrive": {err: io.ErrUnexpectedEOF},
	} {
		t.Run(name, func(t *testing.T) {
			core, logs := observer.New(zap.DebugLevel)
			agent := NewHTTPAgent(HTTPAgentOptions{
				Config: HTTPAgentData{
					URL: "https://{{ secrets.HOOK_ID }}.example.net/hook", Method: "POST",
					Secrets: map[string]string{"HOOK_ID": "Hook-zq7marka"},
				},
				HTTP:   answer,
				Logger: zap.New(core),
			})

			_, err := agent.Call(context.Background(), userTurn("t", "hi"))

			require.Len(t, logs.All(), 1)
			assert.Equal(t, "https://[redacted].example.net", logs.All()[0].ContextMap()["url"])
			if err != nil {
				assert.NotContains(t, err.Error(), "zq7marka")
			}
		})
	}
}

func TestHTTPAgentReportsAnErrorResponseWithSecretsScrubbed(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("x-request-id", "req-9")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte("bad token tok-abcdef123"))
	}))
	defer srv.Close()
	agent := NewHTTPAgent(HTTPAgentOptions{
		Config: HTTPAgentData{URL: srv.URL + "/chat?key={{ secrets.TOKEN }}", Method: "POST", Secrets: map[string]string{"TOKEN": "tok-abcdef123"}},
		HTTP:   openHTTP(),
	})

	_, err := agent.Call(context.Background(), userTurn("t", "hi"))
	require.Error(t, err)
	assert.Equal(t, "HTTP 401: Unauthorized from "+srv.URL+"/chat (request-id: req-9): bad token [redacted]", err.Error())
}

func TestHeaderTemplateRefusesALineBreak(t *testing.T) {
	agent := NewHTTPAgent(HTTPAgentOptions{
		Config: HTTPAgentData{URL: "http://agent.example/", Method: "POST", Headers: []HeaderEntry{{Key: "X-In", Value: "{{ input }}"}}},
		HTTP:   openHTTP(),
	})
	_, err := agent.Call(context.Background(), userTurn("t", "a\r\nInjected: yes"))
	require.ErrorContains(t, err, `Failed to render headers template (header "X-In")`)
}

// engineServer answers execute_sync with body and records the event it got.
func engineServer(t *testing.T, status int, body string, got *string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		*got = string(raw)
		assert.Equal(t, "/go/studio/execute_sync", r.URL.Path)
		assert.Equal(t, "engine-secret", r.Header.Get(NLPInternalSecretHeader))
		assert.Equal(t, "630000", r.Header.Get(nlpCallTimeoutHeader), "the engine must know how long the turn waits")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
}

func codeAgentFor(url string) *CodeAgent {
	return NewCodeAgent(CodeAgentData{AgentID: "ag", Code: "def run(input): return input",
		Inputs: []IO{{Identifier: "question", Type: "str"}}, Outputs: []IO{{Identifier: "answer", Type: "str"}}},
		EngineAgentOptions{ProjectAPIKey: "sk-lw-project-key", Parameters: jsjson.NewObject().Set("tier", "gold"),
			Transport: TransportInput{NLPServiceURL: url, NLPInternalSecret: "engine-secret"}})
}

func TestCodeAgentRunsASynthesizedWorkflowAndKeepsTheSession(t *testing.T) {
	var event string
	srv := engineServer(t, 200, `{"status":"success","result":{"answer":"42"},"nodes":{"code_agent":{"outputs":{"answer":"42","session":{"n":1}}}}}`, &event)
	defer srv.Close()
	agent := codeAgentFor(srv.URL + "/")

	reply, err := agent.Call(context.Background(), userTurn("t", "what is it"))
	require.NoError(t, err)
	assert.Equal(t, "42", reply)
	assert.Contains(t, event, `"type":"execute_flow"`)
	assert.Contains(t, event, `"workflow_id":"scenario-code-ag"`)
	assert.Contains(t, event, `"inputs":[{"question":"what is it"}]`)
	assert.Contains(t, event, `"params":{"tier":"gold"}`)
	held, _ := agent.sessions.of("t")
	assert.Equal(t, `{"n":1}`, jsjson.Stringify(held))
}

func TestCodeAgentWordsAUserCodeFailureForTheCustomer(t *testing.T) {
	var event string
	srv := engineServer(t, 200, `{"status":"error","error":{"type":"ValueError","traceback":"Traceback\n  ValueError: boom sk-lw-project-key"}}`, &event)
	defer srv.Close()

	_, err := codeAgentFor(srv.URL).Call(context.Background(), userTurn("t", "x"))
	require.Error(t, err)
	assert.Equal(t, strings.Join([]string{
		"SerializedCodeAgentAdapter: user code raised an error during execution.",
		"  type: ValueError",
		"  user code error:",
		"    Traceback",
		"      ValueError: boom [redacted]",
	}, "\n"), err.Error())
}

func TestCodeAgentHidesTheEngineAddressOnAServiceFailure(t *testing.T) {
	var event string
	srv := engineServer(t, 502, `{"error":{"type":"engine_error","message":"upstream http://10.0.0.7:5561/x failed"}}`, &event)
	defer srv.Close()

	_, err := codeAgentFor(srv.URL).Call(context.Background(), userTurn("t", "x"))
	require.Error(t, err)
	assert.Equal(t, "SerializedCodeAgentAdapter: NLP service returned HTTP 502.\n  body:\n    upstream [redacted] failed", err.Error())
}

func TestWorkflowAgentNamesAMissingOutputField(t *testing.T) {
	var event string
	srv := engineServer(t, 200, `{"status":"success","result":{"other":"x"}}`, &event)
	defer srv.Close()
	agent := NewWorkflowAgent(WorkflowAgentData{Workflow: jsjson.NewObject().Set("name", "wf"), ScenarioOutputField: ptr("answer")},
		EngineAgentOptions{ProjectAPIKey: "k", Transport: TransportInput{NLPServiceURL: srv.URL, NLPInternalSecret: "engine-secret"}})

	_, err := agent.Call(context.Background(), userTurn("t", "x"))
	require.EqualError(t, err, `Scenario output field "answer" not found in agent output. Available fields: other`)
	assert.Contains(t, event, `"api_key":"k"`)
	assert.Contains(t, event, `"inputs":[{"input":"x"}]`)
}

func TestConnectedAgentRetriesABusyAgentThenRecordsTheInstance(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		assert.Equal(t, "/api/v1/agents/ag/call", r.URL.Path)
		assert.Equal(t, "sk-key", r.Header.Get("X-Auth-Token"))
		if calls == 1 {
			w.Header().Set("Retry-After", "0.01")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_, _ = w.Write([]byte(`{"output":"done","session":"s1","instance":{"hostname":"box","label":null}}`))
	}))
	defer srv.Close()
	agent := NewConnectedAgent(ConnectedAgentData{AgentID: "ag", Endpoint: srv.URL + "/", TimeoutMs: 1000}, ConnectedAgentOptions{ProjectAPIKey: "sk-key"})
	agent.sleep = func(context.Context, time.Duration) {}

	reply, err := agent.Call(context.Background(), userTurn("t", "go"))
	require.NoError(t, err)
	assert.Equal(t, "done", reply)
	assert.Equal(t, 2, calls)
	assert.Equal(t, &Instance{Hostname: "box"}, agent.ServedInstance())
}

// @scenario "The Go runner sends object values in params"
func TestConnectedAgentSendsObjectValuesInParams(t *testing.T) {
	var body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body = string(raw)
		_, _ = w.Write([]byte(`{"output":"done","instance":{"hostname":"box","label":null}}`))
	}))
	defer srv.Close()
	parsed, err := jsjson.Parse([]byte(`{"loyalty_tier":"gold","customers":[{"name":"Anna"}],"project":{}}`))
	require.NoError(t, err)
	parameters, ok := parsed.(*jsjson.Object)
	require.True(t, ok)
	agent := NewConnectedAgent(ConnectedAgentData{AgentID: "ag", Endpoint: srv.URL, TimeoutMs: 1000},
		ConnectedAgentOptions{ProjectAPIKey: "k", Parameters: parameters})

	_, err = agent.Call(context.Background(), userTurn("t", "go"))
	require.NoError(t, err)
	assert.Contains(t, body, `"params":{"loyalty_tier":"gold","customers":[{"name":"Anna"}],"project":{}}`)
	assert.NotContains(t, body, `"run"`)
}

func TestConnectedAgentNamesTheRelaysCode(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"code":"agent_offline","message":"No instance is connected."}`))
	}))
	defer srv.Close()
	agent := NewConnectedAgent(ConnectedAgentData{AgentID: "ag", Endpoint: srv.URL, TimeoutMs: 1000}, ConnectedAgentOptions{ProjectAPIKey: "k"})

	_, err := agent.Call(context.Background(), userTurn("t", "go"))
	require.EqualError(t, err, "Connected agent call failed (agent_offline): No instance is connected.")
}

func TestSessionAboveTheCapIsRefused(t *testing.T) {
	var s sessions
	err := s.store("t", strings.Repeat("x", SessionMaxBytes))
	require.ErrorContains(t, err, "Agent session too large (agent_payload_too_large)")
}

func TestPromptTemplateReadsTheConversationOnlyInAnExpression(t *testing.T) {
	assert.True(t, referencesConversation("History: {{ messages }}"))
	assert.True(t, referencesConversation("{% for m in messagesJson %}{% endfor %}"))
	assert.False(t, referencesConversation("Read the messages carefully"))
	assert.False(t, referencesConversation(`{{ "messages" }}`))
}

func TestWorkflowEntryInputsCarryObjectAndListParametersAsJSON(t *testing.T) {
	parameters := jsjson.NewObject().Set("ids", []any{1.0, 2.0}).
		Set("account", jsjson.NewObject().Set("id", "a1")).Set("tier", "gold").Set("seats", 3.0)
	agent := NewWorkflowAgent(WorkflowAgentData{}, EngineAgentOptions{Parameters: parameters})

	inputs := agent.inputValues(userTurn("t", "hi"))

	for name, want := range map[string]string{"ids": "[1,2]", "account": `{"id":"a1"}`, "tier": "gold", "seats": "3"} {
		got, _ := inputs.Get(name)
		assert.Equal(t, want, got, name)
	}
}

// bindingsServer answers every call a target makes and records the private
// endpoint headers each one carried, "|" when none.
func bindingsServer(t *testing.T, got *[]string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*got = append(*got, r.URL.Path+" "+r.Header.Get("X-LangWatch-Private-Endpoints")+"|"+r.Header.Get("X-LangWatch-Project-Id"))
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/go/proxy/v1/chat/completions":
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
		default:
			_, _ = w.Write([]byte(`{"status":"success","result":{"output":"ok"},"text":"ok"}`))
		}
	}))
}

func TestBuildSendsTheBindingsOnlyToTheEnginesModelCalls(t *testing.T) {
	bindings := map[string]string{"X-LangWatch-Private-Endpoints": "signed-envelope", "X-LangWatch-Project-Id": "project_1"}
	cases := []struct {
		name  string
		data  func(url string) AdapterData
		route func(url string) *ExecuteSyncRoute
		want  string
	}{
		{"prompt model call", func(string) AdapterData {
			return AdapterData{Type: "prompt", Prompt: &PromptConfigData{SystemPrompt: "be kind"}}
		}, nil, "/go/proxy/v1/chat/completions signed-envelope|project_1"},
		{"workflow direct post", func(string) AdapterData {
			return AdapterData{Type: "workflow", Workflow: &WorkflowAgentData{Workflow: jsjson.NewObject().Set("name", "wf")}}
		}, func(url string) *ExecuteSyncRoute { return &ExecuteSyncRoute{Mode: "direct", NLPServiceURL: url} },
			"/go/studio/execute_sync signed-envelope|project_1"},
		{"workflow relay post sends none; the control plane sets its own", func(string) AdapterData {
			return AdapterData{Type: "workflow", Workflow: &WorkflowAgentData{Workflow: jsjson.NewObject().Set("name", "wf")}}
		}, func(url string) *ExecuteSyncRoute { return &ExecuteSyncRoute{Mode: "relay", RelayBaseURL: url} },
			"/api/scenario/execute-sync |"},
		{"code target sends none", func(string) AdapterData {
			return AdapterData{Type: "code", Code: &CodeAgentData{AgentID: "ag", Code: "def run(i): return i",
				Outputs: []IO{{Identifier: "output", Type: "str"}}}}
		}, func(url string) *ExecuteSyncRoute { return &ExecuteSyncRoute{Mode: "direct", NLPServiceURL: url} },
			"/go/studio/execute_sync |"},
		{"HTTP agent target sends none", func(url string) AdapterData {
			return AdapterData{Type: "http", HTTP: &HTTPAgentData{URL: url + "/agent", Method: "POST", OutputPath: ptr("$.text")}}
		}, nil, "/agent |"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			srv := bindingsServer(t, &got)
			defer srv.Close()
			var route *ExecuteSyncRoute
			if tc.route != nil {
				route = tc.route(srv.URL)
			}
			agent, err := Build(BuildInput{
				Data: tc.data(srv.URL), ModelParams: LiteLLMParams{"model": "openai/gpt-5"}, NLPServiceURL: srv.URL,
				ProjectAPIKey: "k", Route: route, Parameters: jsjson.NewObject(), HTTP: openHTTP(),
				PrivateEndpointsHeaders: bindings,
			})
			require.NoError(t, err)

			_, err = agent.Call(context.Background(), userTurn("t", "hi"))
			require.NoError(t, err)
			assert.Equal(t, []string{tc.want}, got)
		})
	}
}
