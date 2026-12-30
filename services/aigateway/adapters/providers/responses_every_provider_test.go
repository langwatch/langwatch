package providers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const (
	geminiToolCallAnswer   = `{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"answer","args":{"result":true}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":5,"totalTokenCount":25}}`
	messagesToolCallAnswer = `{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-4-5","content":[{"type":"tool_use","id":"call_1","name":"answer","input":{"result":true}}],"stop_reason":"tool_use","usage":{"input_tokens":20,"output_tokens":5}}`
	converseToolCallAnswer = `{"output":{"message":{"role":"assistant","content":[{"toolUse":{"toolUseId":"call_1","name":"answer","input":{"result":true}}}]}},"stopReason":"tool_use","usage":{"inputTokens":20,"outputTokens":5,"totalTokens":25}}`
)

// @scenario "A provider without a Responses route gets its own request shape"
func TestResponses_EachProviderGetsItsOwnRequestShape(t *testing.T) {
	const body = `{"model":"m","instructions":"Answer with the tool.","input":"Is the sky blue?","store":false,
		"tools":[{"type":"function","name":"answer","parameters":{"type":"object","properties":{"result":{"type":"boolean"}}}}],
		"tool_choice":{"type":"function","name":"answer"}}`

	cases := map[string]struct {
		cred   domain.Credential
		model  string
		answer string
		path   string
		turns  string // the field that holds the conversation on the provider's wire
	}{
		"Gemini": {
			cred:   domain.Credential{ProviderID: domain.ProviderGemini, APIKey: "k"},
			model:  "gemini-3.5-flash-lite",
			answer: geminiToolCallAnswer, turns: "contents",
			path: "/v1beta/models/gemini-3.5-flash-lite:generateContent",
		},
		"Vertex": {
			cred:   domain.Credential{ProviderID: domain.ProviderVertex, Extra: map[string]string{"project_id": "p1", "region": "us-central1"}},
			model:  "gemini-3.5-flash-lite",
			answer: geminiToolCallAnswer, turns: "contents",
			path: "/v1/projects/p1/locations/us-central1/publishers/google/models/gemini-3.5-flash-lite:generateContent",
		},
		"Bedrock at a private endpoint": {
			cred:   domain.Credential{ProviderID: domain.ProviderBedrock, Extra: map[string]string{"access_key": "AKIDTEST", "secret_key": "not-a-secret", "region": "eu-central-1"}},
			model:  "anthropic.claude-haiku-4-5",
			answer: converseToolCallAnswer, turns: "messages",
			path: "/model/anthropic.claude-haiku-4-5/converse",
		},
		"custom": {
			cred:   domain.Credential{ProviderID: domain.ProviderCustom, APIKey: "k"},
			model:  "qwen3-14b",
			answer: mistralToolCallAnswer, turns: "messages",
			path: "/v1/chat/completions",
		},
		"Anthropic behind a base URL": {
			cred:   domain.Credential{ProviderID: domain.ProviderAnthropic, APIKey: "k"},
			model:  "claude-haiku-4-5",
			answer: messagesToolCallAnswer, turns: "messages",
			path: "/v1/messages",
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			upstream := newRecordedUpstream(t, http.StatusOK, tc.answer)
			router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}})
			require.NoError(t, err)
			t.Cleanup(router.Close)
			cred := tc.cred
			cred.ID = "mp-responses"
			extra := map[string]string{"base_url": upstream.server.URL}
			for k, v := range tc.cred.Extra {
				extra[k] = v
			}
			cred.Extra = extra

			resp, err := router.Dispatch(context.Background(), &domain.Request{
				Type: domain.RequestTypeResponses, Model: tc.model, Body: []byte(body),
				Resolved: &domain.ResolvedModel{ProviderID: cred.ProviderID, ModelID: tc.model},
			}, cred)
			require.NoError(t, err)
			require.Equal(t, http.StatusOK, resp.StatusCode, string(resp.Body))

			path, sent, _, hits := upstream.snapshot()
			assert.Equal(t, 1, hits)
			assert.Equal(t, tc.path, path)
			var wire map[string]json.RawMessage
			require.NoError(t, json.Unmarshal([]byte(sent), &wire), sent)
			assert.Contains(t, wire, tc.turns, sent)
			assert.NotContains(t, wire, "input", "no Responses field reaches the provider: %s", sent)
			assert.NotContains(t, wire, "store", sent)
			assert.Contains(t, sent, "Answer with the tool.", "the instructions arrive")

			var answer struct {
				Output []struct{ Type, Name, Arguments string }
				Usage  struct {
					InputTokens  int `json:"input_tokens"`
					OutputTokens int `json:"output_tokens"`
				}
			}
			require.NoError(t, json.Unmarshal(resp.Body, &answer), string(resp.Body))
			require.NotEmpty(t, answer.Output)
			call := answer.Output[len(answer.Output)-1]
			assert.Equal(t, "function_call", call.Type)
			assert.Equal(t, "answer", call.Name)
			assert.JSONEq(t, `{"result":true}`, call.Arguments)
			assert.Equal(t, 20, answer.Usage.InputTokens)
			assert.Equal(t, 5, answer.Usage.OutputTokens)
			assert.Equal(t, 20, resp.Usage.PromptTokens)
		})
	}
}

// @scenario "A provider with its own Responses route gets the body as written"
func TestResponses_OnlyProvidersWithoutTheRouteAreConverted(t *testing.T) {
	azure := domain.Credential{ProviderID: domain.ProviderAzure, DeploymentMap: map[string]string{"helpdesk": "claude-haiku-4-5"}}
	cases := []struct {
		cred  domain.Credential
		model string
		want  bool
	}{
		{domain.Credential{ProviderID: domain.ProviderOpenAI}, "gpt-6-luna", false},
		{domain.Credential{ProviderID: domain.ProviderXAI}, "grok-5", false},
		{azure, "gpt-6-luna", false},
		{azure, "claude-haiku-4-5", true},
		{azure, "helpdesk", true},
		{domain.Credential{ProviderID: domain.ProviderAnthropic}, "claude-haiku-4-5", true},
		{domain.Credential{ProviderID: domain.ProviderGroq}, "qwen3-32b", true},
		{domain.Credential{ProviderID: domain.ProviderCerebras}, "gpt-oss-120b", true},
		{domain.Credential{ProviderID: domain.ProviderDeepSeek}, "deepseek-chat", true},
	}
	for _, tc := range cases {
		assert.Equal(t, tc.want, responsesNeedTranslation(tc.cred, tc.model), "%s/%s", tc.cred.ProviderID, tc.model)
	}
}

// @scenario "A parameter a converted request drops is reported or refused"
func TestResponses_AGeminiCredentialWithItsOwnAddressFollowsTheGeminiRules(t *testing.T) {
	upstream := newRecordedUpstream(t, http.StatusOK, geminiAnswer(geminiText, "STOP"))
	cred := domain.Credential{ID: "g", ProviderID: domain.ProviderGemini, APIKey: "k", Extra: map[string]string{"base_url": upstream.server.URL}}
	ask := func(kind domain.RequestType, body string) error {
		_, err := newLocalRouter(t).Dispatch(context.Background(), &domain.Request{
			Type: kind, Model: "gemini-3.5-flash-lite", Body: []byte(body),
			Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderGemini, ModelID: "gemini-3.5-flash-lite"},
		}, cred)
		return err
	}
	require.ErrorContains(t, ask(domain.RequestTypeResponses, `{"model":"m","input":"hi","seed":1,"drop_tuning_params":false}`), "refusing to drop 'seed'")
	require.NoError(t, ask(domain.RequestTypeChat, `{"model":"m","messages":[{"role":"user","content":"hi"}],"seed":1,"drop_tuning_params":false}`), "chat stays as it was")
}
