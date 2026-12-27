package providers

import (
	"cmp"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfproviderutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/app/pipeline"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Spec: specs/ai-gateway/openai-param-compat.feature

// claudeLane is a provider that runs Claude, with its name for a model.
type claudeLane struct {
	name, prefix string
	cred         domain.Credential
}

var ordinaryClaude = claudeLane{name: "bedrock", prefix: "eu.anthropic."}

// vertexStandIn answers in place of Claude on Vertex, whose address is fixed,
// and keeps the body bifrost would send, without the fields it takes out last.
type vertexStandIn struct {
	bedrockStandIn
	sent []byte
}

func (v *vertexStandIn) PreLLMHook(ctx *bfschemas.BifrostContext, req *bfschemas.BifrostRequest) (*bfschemas.BifrostRequest, *bfschemas.LLMPluginShortCircuit, error) {
	if req.ChatRequest != nil {
		v.sent, _ = bfproviderutils.CheckContextAndGetRequestBody(ctx, req.ChatRequest, func() (bfproviderutils.RequestBodyWithExtraParams, error) {
			return bfanthropic.ToAnthropicChatRequest(ctx, req.ChatRequest)
		})
	} else {
		v.sent, _ = bfanthropic.BuildAnthropicResponsesRequestBody(ctx, req.ResponsesRequest, bfanthropic.AnthropicRequestBuildConfig{Provider: bfschemas.Vertex})
	}
	_, model, _ := req.GetRequestFields()
	v.sent, _ = bfanthropic.StripUnsupportedFieldsFromRawBody(v.sent, bfschemas.Vertex, model)
	return req, &bfschemas.LLMPluginShortCircuit{Response: &bfschemas.BifrostResponse{
		ChatResponse: &bfschemas.BifrostChatResponse{}, ResponsesResponse: &bfschemas.BifrostResponsesResponse{},
	}}, nil
}

// thinkingBody is the body the lane's provider would get for one request.
func thinkingBody(t *testing.T, lane claudeLane, kind domain.RequestType, model, fields string) (gjson.Result, error) {
	t.Helper()
	var sent []byte
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusUnprocessableEntity)
	}))
	defer provider.Close()
	router, standIn := newBedrockStandIn(t)
	cred, vertex := ordinaryBedrockCred(), &vertexStandIn{}
	switch lane.name {
	case ordinaryClaude.name:
	case "private bedrock":
		router, cred = newLocalRouter(t), vpceBedrockCred(provider.URL)
	case "vertex":
		router, cred = routerWith(t, vertex), domain.Credential{ID: "v", ProviderID: domain.ProviderVertex, Extra: map[string]string{
			"project_id": "p1", "region": "eu", "auth_credentials": `{"type":"service_account"}`,
		}}
	default:
		router, cred = newLocalRouter(t), lane.cred
		cred.APIKey = "k"
		cred.Extra = map[string]string{"base_url": provider.URL, "endpoint": provider.URL}
	}
	model = lane.prefix + model
	_, err := router.Dispatch(context.Background(), &domain.Request{
		Type: kind, Model: model, Body: []byte(`{"model":"m",` + fields + `}`),
		Resolved: &domain.ResolvedModel{ProviderID: cred.ProviderID, ModelID: model},
	}, cred)
	if len(standIn.bodies) > 0 {
		sent, _ = json.Marshal(standIn.bodies[0])
	}
	if vertex.sent != nil {
		sent = vertex.sent
	}
	return gjson.ParseBytes(sent), err
}

// ownFields are the model's own fields in a body: Converse keeps them apart.
func ownFields(sent gjson.Result) gjson.Result {
	if own := sent.Get("additionalModelRequestFields"); own.Exists() {
		return own
	}
	return sent
}

var claudeLanes = []claudeLane{
	ordinaryClaude,
	{name: "private bedrock", prefix: "eu.anthropic."},
	{name: "vertex"},
	{name: "anthropic", cred: domain.Credential{ID: "a", ProviderID: domain.ProviderAnthropic}},
	{name: "azure", cred: domain.Credential{ID: "z", ProviderID: domain.ProviderAzure}},
}

// effortOn is the effort the lane's provider gets: bifrost takes it out on Vertex
// for the models it does not know.
func (l claudeLane) effortOn(model, effort string) string {
	if l.name == "vertex" && !bfanthropic.SupportsEffortParameter(model) {
		return ""
	}
	return effort
}

// lanesOf leaves out chat on Azure, which gets the caller's body as it is.
func lanesOf(kind domain.RequestType) []claudeLane {
	if kind == domain.RequestTypeChat {
		return claudeLanes[:4]
	}
	return claudeLanes
}

const (
	adaptive      = `{"type":"adaptive","display":"summarized"}`
	thinkingChat  = `"messages":[{"role":"user","content":"hi"}],"reasoning_effort":`
	thinkingInput = `"input":"hi","reasoning":{"effort":`
)

// @scenario "Claude 5 models take a thinking level in the form they accept"
func TestClaude5Thinking_EveryLane(t *testing.T) {
	for _, tc := range []struct{ model, effort, thinking, sent string }{
		{"claude-opus-5-5", "low", adaptive, "low"},
		{"claude-opus-5-5", "minimal", adaptive, "low"},
		{"claude-sonnet-5-5", "xhigh", adaptive, "xhigh"},
		{"claude-haiku-5-5", "max", adaptive, "max"},
		{"claude-opus-5", "medium", adaptive, "medium"},
		{"claude-sonnet-5-5", "none", `{"type":"between_tools"}`, ""},
		{"claude-haiku-5-5", "none", `{"type":"disabled"}`, ""},
	} {
		for kind, fields := range map[domain.RequestType]string{
			domain.RequestTypeChat:      thinkingChat + `"` + tc.effort + `"`,
			domain.RequestTypeResponses: thinkingInput + `"` + tc.effort + `"}`,
		} {
			for _, lane := range lanesOf(kind) {
				t.Run(lane.name+" "+string(kind)+" "+tc.model+" "+tc.effort, func(t *testing.T) {
					sent, err := thinkingBody(t, lane, kind, tc.model, fields)
					own := ownFields(sent)
					require.NotEmpty(t, own.Raw, "%v", err)
					assert.JSONEq(t, tc.thinking, cmp.Or(own.Get("thinking").Raw, "{}"), sent.Raw)
					assert.Equal(t, lane.effortOn(tc.model, tc.sent), own.Get("output_config.effort").String(), sent.Raw)
					assert.False(t, sent.Get("inferenceConfig.maxTokens").Exists(), "no output cap the caller did not set")
				})
			}
		}
	}
}

// @scenario "Claude 5 models take a thinking level in the form they accept"
func TestClaude5Thinking_BesideASchemaAndTools(t *testing.T) {
	for _, model := range []string{"claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"} {
		for name, fields := range map[string][2]string{
			"a schema":           {"," + chatWithSchema, "," + responsesWithSchema},
			"tools":              {"," + chatLookTool, `,"tools":[` + lookTool + `]`},
			"a schema and tools": {"," + chatWithSchema + "," + chatLookTool, "," + responsesWithSchema + `,"tools":[` + lookTool + `]`},
		} {
			for at, kind := range []domain.RequestType{domain.RequestTypeChat, domain.RequestTypeResponses} {
				effort := []string{thinkingChat + `"low"`, thinkingInput + `"low"}`}[at]
				for _, lane := range lanesOf(kind) {
					t.Run(lane.name+" "+string(kind)+" "+model+" "+name, func(t *testing.T) {
						sent, err := thinkingBody(t, lane, kind, model, effort+fields[at])
						own := ownFields(sent)
						require.NotEmpty(t, own.Raw, "%v", err)
						assert.JSONEq(t, adaptive, own.Get("thinking").Raw, sent.Raw)
						assert.Equal(t, lane.effortOn(model, "low"), own.Get("output_config.effort").String(), sent.Raw)
						assert.False(t, sent.Get("toolConfig.toolChoice.tool").Exists(), "a model that thinks is not forced: %s", sent.Raw)
						if lane.name == "vertex" && name != "tools" {
							assert.Equal(t, "auto", sent.Get("tool_choice.type").String(), "a model that thinks is not forced: %s", sent.Raw)
						}
						if name != "tools" {
							assert.Contains(t, sent.Raw, `"even"`, "the schema is still sent")
						}
						if name != "a schema" {
							assert.Contains(t, sent.Raw, `"look"`, "the caller's tool is still sent")
						}
					})
				}
			}
		}
	}
}

// @scenario "Claude 5 models take a thinking level in the form they accept"
func TestClaude5Thinking_Claude4KeepsItsBudget(t *testing.T) {
	for kind, fields := range map[domain.RequestType]string{
		domain.RequestTypeChat: thinkingChat + `"low"`, domain.RequestTypeResponses: thinkingInput + `"low"}`,
	} {
		for _, lane := range lanesOf(kind) {
			sent, err := thinkingBody(t, lane, kind, "claude-haiku-4-5", fields)
			own := ownFields(sent)
			require.NotEmpty(t, own.Raw, "%v", err)
			assert.Equal(t, "enabled", own.Get("thinking.type").String(), "%s %s: %s", lane.name, kind, sent.Raw)
			assert.GreaterOrEqual(t, own.Get("thinking.budget_tokens").Int(), int64(anthropicMinimumThinkingBudget))
			assert.False(t, own.Get("output_config").Exists(), sent.Raw)
		}
	}
}

// @scenario "A thinking level that does not reach Claude on Vertex AI is reported"
func TestClaude5Thinking_EffortOnVertexIsReported(t *testing.T) {
	const model = "claude-opus-5-5"
	if bfanthropic.SupportsEffortParameter(model) {
		t.Fatal("bifrost now sends this effort: drop losesEffort")
	}
	const messages = `"max_tokens":3000,"messages":[{"role":"user","content":"hi"}],"thinking":{"type":"adaptive"},"output_config":{"effort":"low"}`
	for kind, tc := range map[domain.RequestType]struct{ fields, name string }{
		domain.RequestTypeChat:      {thinkingChat + `"low"`, "reasoning_effort"},
		domain.RequestTypeResponses: {thinkingInput + `"low"}`, "reasoning.effort"},
		domain.RequestTypeMessages:  {messages, "output_config.effort"},
	} {
		router, cred := routerWith(t, &vertexStandIn{}), vertexCredential(t, nil)
		ctx := pipeline.NewMetaContext(context.Background())
		req := &domain.Request{
			Type: kind, Model: model, Body: []byte(`{"model":"m",` + tc.fields + `}`),
			Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderVertex, ModelID: model},
		}
		_, err := router.Dispatch(ctx, req, cred)
		require.NoError(t, err)
		assert.Equal(t, []string{tc.name}, pipeline.MetaFromContext(ctx).Snapshot().ParamsDropped)

		if kind != domain.RequestTypeMessages {
			req.Body = []byte(`{"model":"m","drop_tuning_params":false,` + tc.fields + `}`)
			_, err = router.Dispatch(ctx, req, cred)
			require.True(t, herr.IsCode(err, domain.ErrUnsupportedParameter), "%s: %v", kind, err)
		}
	}
}

// @scenario "Claude 5 models take a thinking level in the form they accept"
func TestClaude5Thinking_MessagesSchemaOnVertexIsNotForced(t *testing.T) {
	const asked = `"max_tokens":3000,"messages":[{"role":"user","content":"hi"}],"output_config":{"format":{"type":"json_schema","schema":` + verdictSchema + `}}`
	const thinking = `,"thinking":{"type":"adaptive"}`
	for _, tc := range []struct{ model, more, choice string }{
		{"claude-haiku-5-5", thinking, "auto"},
		{"claude-opus-5-5", thinking, "auto"},
		{"claude-opus-5-5", "", "auto"},
		{"claude-haiku-5-5", "", "tool"},
		{"claude-haiku-4-5", "", "tool"},
	} {
		sent, err := thinkingBody(t, claudeLane{name: "vertex"}, domain.RequestTypeMessages, tc.model, asked+tc.more)
		require.NotEmpty(t, sent.Raw, "%v", err)
		assert.Equal(t, tc.choice, sent.Get("tool_choice.type").String(), sent.Raw)
		assert.Contains(t, sent.Get("tools").Raw, `"even"`)
	}
}

// @scenario "Claude 5 models take a thinking level in the form they accept"
func TestClaude5Thinking_Streamed(t *testing.T) {
	for _, req := range []*domain.Request{
		bedrockChatRequest(bedrockOpus, thinkingChat+`"low","stream":true`),
		bedrockResponsesRequest(bedrockOpus, thinkingInput+`"low"},"stream":true`),
	} {
		router, standIn := newBedrockStandIn(t)
		_, _ = router.DispatchStream(context.Background(), req, ordinaryBedrockCred()) // the stand-in answers no stream
		require.Len(t, standIn.bodies, 1)
		sent, err := json.Marshal(standIn.bodies[0].AdditionalModelRequestFields)
		require.NoError(t, err)
		assert.JSONEq(t, `{"thinking":`+adaptive+`,"output_config":{"effort":"low"}}`, string(sent))
	}
}

// @scenario "Claude 5 models take a thinking level in the form they accept"
func TestClaude5Thinking_FromMessages(t *testing.T) {
	const asked = `"max_tokens":3000,"messages":[{"role":"user","content":"hi"}],"thinking":`
	for _, lane := range claudeLanes[:2] {
		for thinking, effort := range map[string]string{
			`{"type":"adaptive"},"output_config":{"effort":"low"}`: "low",
			`{"type":"enabled","budget_tokens":2048}`:              "",
		} {
			sent, err := thinkingBody(t, lane, domain.RequestTypeMessages, "claude-opus-5-5", asked+thinking)
			own := ownFields(sent)
			require.NotEmpty(t, own.Raw, "%v", err)
			assert.Equal(t, "adaptive", own.Get("thinking.type").String(), sent.Raw)
			assert.False(t, own.Get("thinking.budget_tokens").Exists(), sent.Raw)
			if effort != "" {
				assert.Equal(t, effort, own.Get("output_config.effort").String(), sent.Raw)
			}
		}
	}
}

// @scenario "Thinking cannot be turned off on a Claude model that always thinks"
func TestClaude5Thinking_NoneIsRefusedWhenTheModelAlwaysThinks(t *testing.T) {
	for kind, fields := range map[domain.RequestType]string{
		domain.RequestTypeChat: thinkingChat + `"none"`, domain.RequestTypeResponses: thinkingInput + `"none"}`,
	} {
		for _, lane := range lanesOf(kind) {
			_, err := thinkingBody(t, lane, kind, "claude-opus-5-5", fields)
			require.True(t, herr.IsCode(err, domain.ErrUnsupportedParameter), "%s %s: %v", lane.name, kind, err)
			assert.Contains(t, refusalText(err), `this model always thinks; "low" makes it think least`)
		}
	}
}

// @scenario "A remark beside the schema does not lose the answer of an older Claude that thinks"
func TestSchemaTool_OlderClaudeThinkingBesideARemark(t *testing.T) {
	chat := bedrockChatRequest(bedrockClaude, thinkingChat+`"low",`+chatWithSchema)
	responses := bedrockResponsesRequest(bedrockClaude, thinkingInput+`"low"},`+responsesWithSchema)
	for _, req := range []*domain.Request{chat, responses} {
		sent := bifrostBedrockBody(t, req, ordinaryBedrockCred())
		assert.False(t, sent.Get("system").Exists(), "nothing is added to the prompt: %s", sent.Raw)

		router, standIn := newBedrockStandIn(t)
		standIn.answer = converseWhole(converseWords+","+converseSchema, "tool_use")
		resp, err := router.Dispatch(context.Background(), req, ordinaryBedrockCred())
		require.NoError(t, err)
		body := gjson.ParseBytes(resp.Body)
		if req.Type == domain.RequestTypeChat {
			assert.JSONEq(t, `{"even":true}`, body.Get("choices.0.message.content").String(), body.Raw)
		} else {
			assertAskedOutput(t, body, `{"even":true}`, 0)
		}
	}
}

// @scenario "A remark beside the schema does not lose the answer of an older Claude that thinks"
func TestSchemaTool_OlderClaudeThinkingBesideARemarkStreamed(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	frames := slices.Concat([]converseFrame{frameStart}, blockWords.frames(0), blockSchema.frames(1), []converseFrame{frameStop("tool_use"), frameMetadata})

	chat, err := readChat(ctx, t, askedStreamOf(ctx, t, bedrockChatRequest(bedrockClaude, thinkingChat+`"low",`+chatWithSchema), frames))
	require.NoError(t, err)
	assert.JSONEq(t, `{"even":true}`, chat.text)

	events := readEvents(ctx, t, askedStreamOf(ctx, t, bedrockResponsesRequest(bedrockClaude, thinkingInput+`"low"},`+responsesWithSchema), frames))
	assertAskedOutput(t, events[len(events)-1].Get("response"), `{"even":true}`, 0)
}

// The Responses body holds this rule only in a schema inside the schema: bifrost
// reads the outer one into fields that have no place for it.
//
// @scenario "A remark beside the schema does not lose the answer of an older Claude that thinks"
func TestSchemaTool_OlderClaudeThinkingKeepsEveryRule(t *testing.T) {
	const schema = `{"type":"object","minProperties":1,"properties":{"even":{"type":"boolean"}}}`
	for _, req := range []*domain.Request{
		bedrockChatRequest(bedrockClaude, thinkingChat+`"low","response_format":{"type":"json_schema","json_schema":{"name":"verdict","schema":`+schema+`}}`),
		bedrockResponsesRequest(bedrockClaude, thinkingInput+`"low"},"text":{"format":{"type":"json_schema","name":"verdict","schema":{"schema":`+schema+`}}}`),
	} {
		sent := bifrostBedrockBody(t, req, ordinaryBedrockCred())
		assert.JSONEq(t, schema, sent.Get("toolConfig.tools.0.toolSpec.inputSchema.json").Raw, "%s: %s", req.Type, sent.Raw)
	}
}

// @scenario "A Messages request keeps its effort on the Anthropic API without streaming"
func TestClaude5Thinking_MessagesKeepTheirEffortOnAnthropic(t *testing.T) {
	const answer = `{"id":"msg_1","type":"message","role":"assistant","model":"m","content":[{"type":"text","text":"ok"}],` +
		`"stop_reason":"end_turn","usage":{"input_tokens":11,"cache_read_input_tokens":4,"output_tokens":7}}`
	const asked = `"max_tokens":3000,"messages":[{"role":"user","content":"hi"}],"thinking":{"type":"adaptive"},"output_config":{"effort":"high"}`
	var sent []byte
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ = io.ReadAll(r.Body)
		if gjson.GetBytes(sent, "stream").Bool() {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, answer)
	}))
	defer provider.Close()
	cred := domain.Credential{ID: "a", ProviderID: domain.ProviderAnthropic, APIKey: "k", Extra: map[string]string{"base_url": provider.URL}}
	router := newLocalRouter(t)
	for _, model := range []string{"claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-4-7", "claude-sonnet-4-6", "claude-opus-4-5"} {
		req := &domain.Request{
			Type: domain.RequestTypeMessages, Model: model, Body: []byte(`{"model":"` + model + `","stream":false,` + asked + `}`),
			Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderAnthropic, ModelID: model},
		}
		ctx := pipeline.NewMetaContext(context.Background())
		resp, err := router.Dispatch(ctx, req, cred)
		require.NoError(t, err, model)
		assert.Equal(t, "high", gjson.GetBytes(sent, "output_config.effort").String(), "%s: %s", model, sent)
		assert.Equal(t, "adaptive", gjson.GetBytes(sent, "thinking.type").String(), model)
		assert.Equal(t, model, gjson.GetBytes(sent, "model").String())
		assert.False(t, gjson.GetBytes(sent, "stream").Exists(), model)
		assert.Equal(t, http.StatusOK, resp.StatusCode, model)
		assert.Equal(t, "ok", gjson.GetBytes(resp.Body, "content.0.text").String(), "%s: %s", model, resp.Body)
		assert.Equal(t, 15, resp.Usage.PromptTokens, model)
		assert.Equal(t, 7, resp.Usage.CompletionTokens, model)
		assert.Equal(t, 4, resp.Usage.CacheReadTokens, model)
		assert.Empty(t, pipeline.MetaFromContext(ctx).Snapshot().ParamsDropped, model)

		streamed := *req
		streamed.Body = []byte(`{"model":"` + model + `","stream":true,` + asked + `}`)
		it, err := router.DispatchStream(context.Background(), &streamed, cred)
		require.NoError(t, err, model)
		for it.Next(context.Background()) {
			_ = it.Chunk()
		}
		assert.Equal(t, "high", gjson.GetBytes(sent, "output_config.effort").String(), "streamed %s: %s", model, sent)
	}
}

// @scenario "A Messages request keeps its effort on the Anthropic API without streaming"
func TestClaude5Thinking_MessagesForwardedMatchTheRawLane(t *testing.T) {
	type call struct {
		body []byte
		beta string
	}
	var sent call
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		sent = call{body: body, beta: r.Header.Get("anthropic-beta")}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"msg_1","type":"message","role":"assistant","content":[],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`)
	}))
	defer provider.Close()
	cred := domain.Credential{ID: "a", ProviderID: domain.ProviderAnthropic, APIKey: "k", Extra: map[string]string{"base_url": provider.URL}}
	router := newLocalRouter(t)
	const asked = `{"model":"m","drop_tuning_params":true,"fallbacks":["x"],"messages":[{"role":"user","content":"hi"}],` +
		`"thinking":{"type":"adaptive"},"output_config":{"effort":"high","task_budget":{"type":"tokens","total":20000}},` +
		`"mcp_servers":[{"type":"url","url":"https://mcp.example.com","name":"acme"}],` +
		`"context_management":{"edits":[{"type":"compact_20260112"}]}}`
	sendTo := func(model string) call {
		_, err := router.Dispatch(context.Background(), &domain.Request{
			Type: domain.RequestTypeMessages, Model: model, Body: []byte(asked),
			Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderAnthropic, ModelID: model},
		}, cred)
		require.NoError(t, err, model)
		return sent
	}
	raw := sendTo("claude-sonnet-5-5") // bifrost knows this one takes an effort
	require.NotEmpty(t, raw.beta, "the raw lane names the betas the body needs")
	for _, model := range []string{"claude-opus-5-5", "claude-haiku-5-5"} {
		forwarded := sendTo(model)
		assert.Equal(t, raw.beta, forwarded.beta, model)
		want, err := sjson.SetBytes(raw.body, "model", model)
		require.NoError(t, err)
		assert.JSONEq(t, string(want), string(forwarded.body), model)
		assert.Equal(t, "high", gjson.GetBytes(forwarded.body, "output_config.effort").String(), model)
		assert.Equal(t, int64(20000), gjson.GetBytes(forwarded.body, "output_config.task_budget.total").Int(), model)
		for _, gone := range []string{"drop_tuning_params", "fallbacks", "stream"} {
			assert.False(t, gjson.GetBytes(forwarded.body, gone).Exists(), "%s keeps %s", model, gone)
		}
	}
}

// @scenario "A Messages request keeps its effort on the Anthropic API without streaming"
func TestClaude5Thinking_MessagesForwardedKeepTheRefusalAndDefaults(t *testing.T) {
	const refusal = `{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}`
	var sent []byte
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Retry-After", "7")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, refusal)
	}))
	defer provider.Close()
	const model = "claude-opus-5-5"
	resp, err := newLocalRouter(t).Dispatch(context.Background(), &domain.Request{
		Type: domain.RequestTypeMessages, Model: model,
		Body:     []byte(`{"model":"m","messages":[{"role":"user","content":"hi"}],"output_config":{"effort":"low"}}`),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderAnthropic, ModelID: model},
	}, domain.Credential{ID: "a", ProviderID: domain.ProviderAnthropic, APIKey: "k", Extra: map[string]string{"base_url": provider.URL}})
	require.NoError(t, err)
	assert.Equal(t, http.StatusBadRequest, resp.StatusCode)
	assert.JSONEq(t, refusal, string(resp.Body))
	assert.Equal(t, "7", resp.Headers["Retry-After"])
	assert.Zero(t, resp.Usage)
	assert.Equal(t, model, gjson.GetBytes(sent, "model").String())
	assert.Equal(t, int64(bfanthropic.AnthropicDefaultMaxTokens), gjson.GetBytes(sent, "max_tokens").Int(), "a body without max_tokens gets the default: %s", sent)
	assert.Equal(t, "low", gjson.GetBytes(sent, "output_config.effort").String())
}
