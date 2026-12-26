package providers

import (
	"context"
	"strings"
	"testing"
	"time"

	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const (
	verdictSchema       = `{"type":"object","properties":{"even":{"type":"boolean"}},"required":["even"]}`
	responsesWithSchema = `"text":{"format":{"type":"json_schema","name":"verdict","schema":` + verdictSchema + `}}`
	chatWithSchema      = `"response_format":{"type":"json_schema","json_schema":{"name":"verdict","schema":` + verdictSchema + `}}`
	chatLookTool        = `"tools":[{"type":"function","function":{"name":"look","parameters":{"type":"object"}}}]`
	schemaTool          = "bf_so_verdict"

	responsesHistory = `"input":[{"role":"user","content":"cats?"},{"type":"function_call","call_id":"c1","name":"look","arguments":"{}"},{"type":"function_call_output","call_id":"c1","output":"7"}]`
	chatHistory      = `"messages":[{"role":"user","content":"cats?"},{"role":"assistant","tool_calls":[{"id":"c1","type":"function","function":{"name":"look","arguments":"{}"}}]},{"role":"tool","tool_call_id":"c1","content":"7"}]`
)

// vertexClaudeBodies are the bodies Vertex would get for one tool choice, from
// /v1/responses and from /v1/chat/completions.
func vertexClaudeBodies(t *testing.T, model, choice string) map[string]gjson.Result {
	t.Helper()
	ctx := context.Background()
	body := func(rest string) []byte { return []byte(`{"model":"m",` + choice + rest + `}`) }
	wire := func(req *bfanthropic.AnthropicMessageRequest, err error) gjson.Result {
		require.NoError(t, err)
		return gjson.ParseBytes(publicWireBody(req))
	}

	call := translatedResponses{
		req:      &domain.Request{Type: domain.RequestTypeResponses, Body: body(responsesHistory + `,"tools":[` + lookTool + `],` + responsesWithSchema)},
		provider: bfschemas.Vertex, model: model, cred: domain.Credential{ProviderID: domain.ProviderVertex},
	}
	bfCtx, bfReq, err := newLocalRouter(t).prepareTranslated(ctx, call)
	require.NoError(t, err)
	_, err = prepareOwnConverter(bfCtx, bfReq, call.cred)
	require.NoError(t, err)
	responses := wire(bfanthropic.ToAnthropicResponsesRequest(bfCtx, bfReq))

	chatReq, _, err := buildChatRequest(ctx, &domain.Request{Type: domain.RequestTypeChat, Model: model, Body: body(chatHistory + "," + chatLookTool + "," + chatWithSchema)}, bfschemas.Vertex, model)
	require.NoError(t, err)
	_, err = settleChatSchema(chatReq, model)
	require.NoError(t, err)
	chat := wire(bfanthropic.ToAnthropicChatRequest(bfschemas.NewBifrostContext(ctx, time.Time{}), chatReq))
	return map[string]gjson.Result{"responses": responses, "chat": chat}
}

// @scenario "A JSON schema holds beside any tool choice"
func TestSchemaTool_ClaudeOnVertex(t *testing.T) {
	const haiku, opus = "claude-haiku-4-5", "claude-opus-5-5@20261001"
	cases := map[string]struct {
		model  string
		choice string
		want   string
		tools  []string
	}{
		"none, a model that refuses a forced tool":  {opus, `"tool_choice":"none",`, `{"type":"auto"}`, []string{schemaTool}},
		"auto, a model that refuses a forced tool":  {opus, `"tool_choice":"auto",`, `{"type":"auto"}`, []string{schemaTool, "look"}},
		"unset, a model that refuses a forced tool": {opus, "", `{"type":"auto"}`, []string{schemaTool, "look"}},

		"none, while thinking": {haiku, `"reasoning":{"effort":"low"},"tool_choice":"none",`, `{"type":"auto"}`, []string{schemaTool}},
		"auto, while thinking": {haiku, `"reasoning":{"effort":"low"},"tool_choice":"auto",`, `{"type":"auto"}`, []string{schemaTool, "look"}},

		"none":     {haiku, `"tool_choice":"none",`, `{"type":"tool","name":"bf_so_verdict"}`, []string{schemaTool}},
		"auto":     {haiku, `"tool_choice":"auto",`, `{"type":"any"}`, []string{schemaTool, "look"}},
		"unset":    {haiku, ``, `{"type":"any"}`, []string{schemaTool, "look"}},
		"required": {haiku, `"tool_choice":"required",`, `{"type":"any"}`, []string{"look"}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			for route, sent := range vertexClaudeBodies(t, tc.model, tc.choice) {
				assert.JSONEq(t, tc.want, sent.Get("tool_choice").Raw, "%s: %s", route, sent.Raw)
				var tools []string
				for _, tool := range sent.Get("tools.#.name").Array() {
					tools = append(tools, tool.String())
				}
				assert.ElementsMatch(t, tc.tools, tools, route)
				assert.Equal(t, tc.model == opus, strings.Contains(sent.Get("system").Raw, schemaToolSpec{name: schemaTool}.instruction()), route)
			}
		})
	}
}

func bedrockChatRequest(model, fields string) *domain.Request {
	return &domain.Request{
		Type: domain.RequestTypeChat, Model: model, Body: []byte(`{"model":"m",` + fields + `}`),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderBedrock, ModelID: model},
	}
}

const (
	noneWithSchemaResponses = `"tool_choice":"none",` + responsesHistory + `,"tools":[` + lookTool + `],` + responsesWithSchema
	noneWithSchemaChat      = `"tool_choice":"none",` + chatHistory + "," + chatLookTool + "," + chatWithSchema
)

// @scenario "A JSON schema holds beside any tool choice"
func TestSchemaTool_NoneWithToolCallsOnOrdinaryBedrock(t *testing.T) {
	for _, model := range []string{bedrockClaude, novaID} {
		for route, thinking := range map[string]string{"plain": "", "thinking": `,"reasoning":{"effort":"low"}`} {
			for _, req := range []*domain.Request{
				bedrockResponsesRequest(model, noneWithSchemaResponses+thinking),
				bedrockChatRequest(model, noneWithSchemaChat+thinking),
			} {
				sent := bifrostBedrockBody(t, req, ordinaryBedrockCred())
				assert.Len(t, sent.Get("toolConfig.tools").Array(), 1, "%s %s: no tool of the caller can be called: %s", model, route, sent.Raw)
				assert.Equal(t, schemaTool, sent.Get("toolConfig.tools.0.toolSpec.name").String())
				assert.Equal(t, thinking == "", sent.Get("toolConfig.toolChoice.tool").Exists(), "only a model that does not think is forced")
				assert.False(t, sent.Get("additionalModelRequestFields.tool_choice").Exists(), "Claude's none would forbid the schema tool too")
			}
		}
	}
}

// @scenario "A JSON schema holds beside any tool choice"
func TestSchemaTool_NoneWithToolCallsStreamedOnChat(t *testing.T) {
	router, standIn := newBedrockStandIn(t)
	req := bedrockChatRequest(bedrockClaude, noneWithSchemaChat+`,"stream":true`)
	_, _ = router.DispatchStream(context.Background(), req, ordinaryBedrockCred()) // the stand-in answers no stream
	require.Len(t, standIn.bodies, 1)
	sent := standIn.bodies[0]
	require.Len(t, sent.ToolConfig.Tools, 1)
	assert.Equal(t, schemaTool, sent.ToolConfig.ToolChoice.Tool.Name)
	assert.Nil(t, sent.AdditionalModelRequestFields)
}

// @scenario "A JSON schema holds beside any tool choice"
func TestSchemaTool_ForcedToolOnOrdinaryBedrock(t *testing.T) {
	for _, choice := range []string{`"required"`, `{"type":"function","name":"look"}`} {
		sent := bifrostBedrockBody(t, bedrockResponsesRequest(bedrockClaude, `"input":"cats?","tool_choice":`+choice+`,"tools":[`+lookTool+`],`+responsesWithSchema), ordinaryBedrockCred())
		assert.Len(t, sent.Get("toolConfig.tools").Array(), 1, "the turn must be the caller's tool: %s", sent.Raw)
		assert.NotContains(t, sent.Get("toolConfig.toolChoice").Raw, schemaTool)
	}
}

// @scenario "A tool choice of none keeps the model from calling a tool"
func TestBedrock_ChatToolChoiceNoneWithToolCallsInTheConversation(t *testing.T) {
	const fields = `"tool_choice":"none",` + chatHistory + "," + chatLookTool
	cred := ordinaryBedrockCred()
	cred.DeploymentMap = map[string]string{"helpdesk": bedrockClaude, "claude-desk": novaID}
	for model, own := range map[string]bool{bedrockClaude: true, "helpdesk": true, novaID: false, "claude-desk": false} {
		sent := bifrostBedrockBody(t, bedrockChatRequest(model, fields), cred)
		assert.Equal(t, own, sent.Get("additionalModelRequestFields.tool_choice.type").String() == "none", "%s: %s", model, sent.Raw)
		assert.Equal(t, "look", sent.Get("toolConfig.tools.0.toolSpec.name").String(), "Bedrock wants the tools declared")
	}
}
