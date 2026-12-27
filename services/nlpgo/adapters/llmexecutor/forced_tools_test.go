package llmexecutor

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app"
)

// @scenario "a Bedrock Claude model that refuses a forced tool is asked to call it"
func TestExecute_StructuredOutput_BedrockClaudeThatRefusesForcedToolsIsAsked(t *testing.T) {
	gw := &fakeGateway{respStatus: 200, respBody: []byte(`{
		"choices":[{"index":0,"finish_reason":"tool_calls","message":{
			"role":"assistant","content":"Here is the answer.",
			"tool_calls":[{"id":"c","type":"function","function":{"name":"lw_so_Verifier","arguments":"{\"output\":true}"}}]
		}}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}
	}`)}

	resp, err := New(gw).Execute(context.Background(), claudeOpusVerifierRequest())
	require.NoError(t, err)

	var body struct {
		ToolChoice any               `json:"tool_choice"`
		Tools      []map[string]any  `json:"tools"`
		Messages   []app.ChatMessage `json:"messages"`
	}
	require.NoError(t, json.Unmarshal(gw.lastReq.Body, &body))
	assert.Equal(t, "auto", body.ToolChoice)
	assert.Len(t, body.Tools, 1)
	require.Len(t, body.Messages, 2)
	assert.Equal(t, app.ChatMessage{Role: "system", Content: askedToolInstruction}, body.Messages[0])
	assert.JSONEq(t, `{"output":true}`, resp.Content)
}

// claudeOpusVerifierRequest asks a model that refuses a forced tool for one
// boolean output.
func claudeOpusVerifierRequest() app.LLMRequest {
	return app.LLMRequest{
		Model:    "bedrock/eu.anthropic.claude-opus-5-5",
		Messages: []app.ChatMessage{{Role: "user", Content: "Is it true?"}},
		ResponseFormat: &app.ResponseFormat{Type: "json_schema", JSONSchema: map[string]any{
			"name": "Verifier",
			"schema": map[string]any{
				"type":       "object",
				"properties": map[string]any{"output": map[string]any{"type": "boolean"}},
			},
		}},
		LiteLLMParams: map[string]any{
			"aws_access_key_id": "AKIA...", "aws_secret_access_key": "secret", "aws_region_name": "eu-central-1",
		},
	}
}

// @scenario "a Bedrock Claude model that answers in prose fails the block"
func TestExecute_StructuredOutput_ProseInsteadOfTheAskedToolFails(t *testing.T) {
	for content, fails := range map[string]bool{
		"It is true.": true,
		"Here it is: {\"output\": true} as asked.": false,
		"{\"output\": true}\nNote: {x} is unset.":  false,
	} {
		message, err := json.Marshal(content)
		require.NoError(t, err)
		gw := &fakeGateway{respStatus: 200, respBody: []byte(`{"choices":[{"index":0,"finish_reason":"stop",
			"message":{"role":"assistant","content":` + string(message) + `}}]}`)}

		_, err = New(gw).Execute(context.Background(), claudeOpusVerifierRequest())
		if fails {
			require.ErrorIs(t, err, errNoStructuredAnswer)
		} else {
			require.NoError(t, err)
		}
	}
}
