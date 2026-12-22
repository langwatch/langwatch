package providers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Mistral serves chat completions only. These tests run the real bifrost
// pipeline against a local server standing in for Mistral (a base URL on the
// credential) and record what it was sent.
//
// Spec: specs/model-providers/mistral-provider.feature

// The body the Instant Evals judge sends on its Responses wire: a forced tool.
const judgeResponsesBody = `{
  "model": "mistral/mistral-5-nano",
  "input": [
    {"role": "developer", "content": "Answer with the tool."},
    {"role": "user", "content": "Is the sky blue?"}
  ],
  "max_output_tokens": 300,
  "store": false,
  "tools": [{"type": "function", "name": "answer", "description": "The verdict", "parameters": {"type": "object", "properties": {"result": {"type": "boolean"}}, "required": ["result"]}, "strict": false}],
  "tool_choice": {"type": "function", "name": "answer"}
}`

const mistralToolCallAnswer = `{"id":"cmpl-1","object":"chat.completion","created":1,"model":"mistral-5-nano","choices":[{"index":0,"message":{"role":"assistant","content":"","tool_calls":[{"id":"call_1","type":"function","function":{"name":"answer","arguments":"{\"result\":true}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`

func mistralResponsesRequest(body string) *domain.Request {
	return &domain.Request{
		Type:     domain.RequestTypeResponses,
		Model:    "mistral-5-nano",
		Body:     []byte(body),
		Resolved: &domain.ResolvedModel{ProviderID: domain.ProviderMistral, ModelID: "mistral-5-nano"},
	}
}

func mistralCredAt(url string) domain.Credential {
	return domain.Credential{
		ID:         "mp-mistral-responses",
		ProviderID: domain.ProviderMistral,
		APIKey:     "mistral-test-key",
		Extra:      map[string]string{"base_url": url + "/v1"},
	}
}

// @scenario "A Responses call to Mistral is converted to a chat completion"
func TestMistral_ResponsesAreConvertedToChatCompletions(t *testing.T) {
	upstream := newRecordedUpstream(t, http.StatusOK, mistralToolCallAnswer)
	router := newTestRouter(t)

	resp, err := router.Dispatch(context.Background(), mistralResponsesRequest(judgeResponsesBody), mistralCredAt(upstream.server.URL))
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode)

	path, sent, auth, hits := upstream.snapshot()
	assert.Equal(t, 1, hits)
	assert.Equal(t, "/v1/chat/completions", path)
	assert.Equal(t, "Bearer mistral-test-key", auth)

	var upstreamBody struct {
		Model    string           `json:"model"`
		Messages []map[string]any `json:"messages"`
		Input    any              `json:"input"`
		Tools    []struct {
			Function struct {
				Name string `json:"name"`
			} `json:"function"`
		} `json:"tools"`
		ToolChoice struct {
			Function struct {
				Name string `json:"name"`
			} `json:"function"`
		} `json:"tool_choice"`
	}
	require.NoError(t, json.Unmarshal([]byte(sent), &upstreamBody), sent)
	assert.Equal(t, "mistral-5-nano", upstreamBody.Model)
	require.Len(t, upstreamBody.Messages, 2, "the Responses input arrives as chat messages: %s", sent)
	assert.Equal(t, "system", upstreamBody.Messages[0]["role"], "Mistral knows no developer role: %s", sent)
	assert.Equal(t, "user", upstreamBody.Messages[1]["role"])
	assert.Nil(t, upstreamBody.Input, "no Responses field reaches the chat endpoint: %s", sent)
	require.Len(t, upstreamBody.Tools, 1, sent)
	assert.Equal(t, "answer", upstreamBody.Tools[0].Function.Name)
	assert.Equal(t, "answer", upstreamBody.ToolChoice.Function.Name, "the forced tool stays forced: %s", sent)

	var answer struct {
		Output []struct {
			Type      string `json:"type"`
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		} `json:"output"`
		Usage struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	require.NoError(t, json.Unmarshal(resp.Body, &answer), string(resp.Body))
	var call *struct {
		Type      string `json:"type"`
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	}
	for i := range answer.Output {
		if answer.Output[i].Type == "function_call" {
			call = &answer.Output[i]
		}
	}
	require.NotNil(t, call, "the tool call comes back as a Responses function_call: %s", resp.Body)
	assert.Equal(t, "answer", call.Name)
	assert.JSONEq(t, `{"result":true}`, call.Arguments)
	assert.Equal(t, 20, answer.Usage.InputTokens)
	assert.Equal(t, 5, answer.Usage.OutputTokens)
}

// @scenario "A Responses call to Mistral is converted to a chat completion"
func TestMistral_StreamingResponsesAreConvertedToChatCompletions(t *testing.T) {
	upstream := newRecordedUpstream(t, http.StatusTeapot, `{"message":"teapot"}`)
	router := newTestRouter(t)

	_, _ = router.DispatchStream(
		context.Background(),
		mistralResponsesRequest(`{"model":"mistral/mistral-5-nano","input":"hi","stream":true}`),
		mistralCredAt(upstream.server.URL),
	)

	// The local server refuses on purpose: what matters is what it was sent.
	path, sent, _, hits := upstream.snapshot()
	require.Equal(t, 1, hits)
	assert.Equal(t, "/v1/chat/completions", path)
	assert.Contains(t, sent, `"messages"`)
	assert.NotContains(t, sent, `"input"`)
}
