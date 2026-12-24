package providers

import (
	"context"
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
func vertexClaudeBodies(t *testing.T, choice string) map[string]gjson.Result {
	t.Helper()
	const model = "claude-haiku-4-5"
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
	require.NoError(t, prepareOwnConverter(bfCtx, bfReq, call.cred))
	responses := wire(bfanthropic.ToAnthropicResponsesRequest(bfCtx, bfReq))

	chatReq, _, err := buildChatRequest(ctx, &domain.Request{Type: domain.RequestTypeChat, Model: model, Body: body(chatHistory + "," + chatLookTool + "," + chatWithSchema)}, bfschemas.Vertex, model)
	require.NoError(t, err)
	require.NoError(t, settleChatSchema(chatReq))
	chat := wire(bfanthropic.ToAnthropicChatRequest(bfschemas.NewBifrostContext(ctx, time.Time{}), chatReq))
	return map[string]gjson.Result{"responses": responses, "chat": chat}
}

// @scenario "A JSON schema holds beside any tool choice"
func TestSchemaTool_ClaudeOnVertex(t *testing.T) {
	cases := map[string]struct {
		choice string
		want   string
		tools  []string
	}{
		"none":     {`"tool_choice":"none",`, `{"type":"tool","name":"bf_so_verdict"}`, []string{schemaTool}},
		"auto":     {`"tool_choice":"auto",`, `{"type":"any"}`, []string{schemaTool, "look"}},
		"unset":    {``, `{"type":"any"}`, []string{schemaTool, "look"}},
		"required": {`"tool_choice":"required",`, `{"type":"any"}`, []string{"look"}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			for route, sent := range vertexClaudeBodies(t, tc.choice) {
				assert.JSONEq(t, tc.want, sent.Get("tool_choice").Raw, "%s: %s", route, sent.Raw)
				var tools []string
				for _, tool := range sent.Get("tools.#.name").Array() {
					tools = append(tools, tool.String())
				}
				assert.ElementsMatch(t, tc.tools, tools, route)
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

// @scenario "A JSON schema holds beside any tool choice"
func TestSchemaTool_NoneWithToolCallsOnOrdinaryBedrock(t *testing.T) {
	responses := `"tool_choice":"none",` + responsesHistory + `,"tools":[` + lookTool + `],` + responsesWithSchema
	chat := `"tool_choice":"none",` + chatHistory + "," + chatLookTool + "," + chatWithSchema
	for route, req := range map[string]*domain.Request{
		"responses": bedrockResponsesRequest(bedrockClaude, responses),
		"chat":      bedrockChatRequest(bedrockClaude, chat),
	} {
		sent := bifrostBedrockBody(t, req, ordinaryBedrockCred())
		assert.Equal(t, schemaTool, sent.Get("toolConfig.toolChoice.tool.name").String(), "%s: %s", route, sent.Raw)
		assert.False(t, sent.Get("additionalModelRequestFields.tool_choice").Exists(), "Claude's none would forbid the schema tool: %s", sent.Raw)
	}

	router, _ := newBedrockStandIn(t)
	for route, req := range map[string]*domain.Request{
		"responses": bedrockResponsesRequest(bedrockClaude, responses+`,"reasoning":{"effort":"low"}`),
		"chat":      bedrockChatRequest(bedrockClaude, chat+`,"reasoning_effort":"low"`),
	} {
		_, err := router.Dispatch(context.Background(), req, ordinaryBedrockCred())
		require.Error(t, err, route)
		assert.Contains(t, err.Error(), "refusing to drop 'tool_choice'", route)
	}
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
func TestBedrock_ChatToolChoiceNoneIsRefusedWhereTheModelHasNone(t *testing.T) {
	router, standIn := newBedrockStandIn(t)
	_, err := router.Dispatch(context.Background(), bedrockChatRequest(novaID, `"tool_choice":"none",`+chatHistory+","+chatLookTool), ordinaryBedrockCred())
	require.Error(t, err)
	assert.Contains(t, err.Error(), "refusing to drop 'tool_choice' for bedrock")
	assert.Empty(t, standIn.bodies)
}
