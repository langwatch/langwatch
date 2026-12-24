package providers

import (
	"cmp"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfproviderutils "github.com/maximhq/bifrost/core/providers/utils"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/pkg/herr"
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
// and keeps the body bifrost would send.
type vertexStandIn struct{ sent []byte }

func (v *vertexStandIn) GetName() string { return "vertex-stand-in" }
func (v *vertexStandIn) Cleanup() error  { return nil }

func (v *vertexStandIn) PostLLMHook(_ *bfschemas.BifrostContext, resp *bfschemas.BifrostResponse, berr *bfschemas.BifrostError) (*bfschemas.BifrostResponse, *bfschemas.BifrostError, error) {
	return resp, berr, nil
}

func (v *vertexStandIn) PreLLMHook(ctx *bfschemas.BifrostContext, req *bfschemas.BifrostRequest) (*bfschemas.BifrostRequest, *bfschemas.LLMPluginShortCircuit, error) {
	if req.ChatRequest != nil {
		v.sent, _ = bfproviderutils.CheckContextAndGetRequestBody(ctx, req.ChatRequest, func() (bfproviderutils.RequestBodyWithExtraParams, error) {
			return bfanthropic.ToAnthropicChatRequest(ctx, req.ChatRequest)
		})
	} else {
		v.sent, _ = bfanthropic.BuildAnthropicResponsesRequestBody(ctx, req.ResponsesRequest, bfanthropic.AnthropicRequestBuildConfig{
			Provider: bfschemas.Vertex, Deployment: req.ResponsesRequest.Model,
		})
	}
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
					assert.Equal(t, tc.sent, own.Get("output_config.effort").String(), sent.Raw)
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
						assert.Equal(t, "low", own.Get("output_config.effort").String(), sent.Raw)
						assert.False(t, sent.Get("toolConfig.toolChoice.tool").Exists(), "a model that thinks is not forced: %s", sent.Raw)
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
