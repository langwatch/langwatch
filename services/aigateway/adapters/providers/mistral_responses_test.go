package providers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	bfopenai "github.com/maximhq/bifrost/core/providers/openai"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/pkg/herr"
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
  "tools": [{"type": "function", "name": "answer", "description": "The verdict", "parameters": {"type": "object", "properties": {"result": {"type": "boolean"}}, "required": ["result"]}, "strict": false},
    {"type": "function", "name": "lookup", "description": "Not forced", "parameters": {"type": "object", "properties": {}}, "strict": false}],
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

// mistralToolCallStream is Mistral's chat stream for one forced tool call,
// ending with a usage chunk and [DONE].
var mistralToolCallStream = []string{
	`{"id":"cmpl-1","object":"chat.completion.chunk","created":1,"model":"mistral-5-nano","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}`,
	`{"id":"cmpl-1","object":"chat.completion.chunk","created":1,"model":"mistral-5-nano","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"answer","arguments":"{\"result\":true}"}}]},"finish_reason":null}]}`,
	`{"id":"cmpl-1","object":"chat.completion.chunk","created":1,"model":"mistral-5-nano","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25}}`,
}

// @scenario "A Responses call to Mistral is converted to a chat completion"
func TestMistral_StreamingResponsesAreConvertedToChatCompletions(t *testing.T) {
	var (
		mu   sync.Mutex
		path string
		sent string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		path, sent = r.URL.Path, string(body)
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		for _, chunk := range mistralToolCallStream {
			_, _ = fmt.Fprintf(w, "data: %s\n\n", chunk)
		}
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(upstream.Close)
	router := newTestRouter(t)

	body := strings.Replace(judgeResponsesBody, `"store": false,`, `"store": false, "stream": true,`, 1)
	it, err := router.DispatchStream(context.Background(), mistralResponsesRequest(body), mistralCredAt(upstream.URL))
	require.NoError(t, err)
	t.Cleanup(func() { _ = it.Close() })

	var events []map[string]any
	for it.Next(context.Background()) {
		var event map[string]any
		require.NoError(t, json.Unmarshal(it.Chunk(), &event), string(it.Chunk()))
		events = append(events, event)
	}
	require.NoError(t, it.Err())

	mu.Lock()
	assert.Equal(t, "/v1/chat/completions", path)
	assert.Contains(t, sent, `"messages"`)
	assert.NotContains(t, sent, `"input"`)
	mu.Unlock()

	require.NotEmpty(t, events)
	var call map[string]any
	for _, event := range events {
		if item, ok := event["item"].(map[string]any); ok && item["type"] == "function_call" {
			call = item
		}
	}
	require.NotNil(t, call, "the tool call streams back as a function_call item: %v", events)
	assert.Equal(t, "answer", call["name"])
	assert.JSONEq(t, `{"result":true}`, call["arguments"].(string))
	assert.Equal(t, "response.completed", events[len(events)-1]["type"], "the stream ends on the terminal event")
	assert.Equal(t, 20, it.Usage().PromptTokens)
	assert.Equal(t, 5, it.Usage().CompletionTokens)
}

// On the stock Mistral provider (no base URL), bifrost replaces a named
// tool_choice with "any". The request keeps only the forced tool, so "any"
// cannot pick another one.
// @scenario "A Responses call to Mistral is converted to a chat completion"
func TestMistral_NamedToolChoiceKeepsOnlyTheForcedTool(t *testing.T) {
	bfCtx := bfschemas.NewBifrostContext(context.Background(), time.Time{})
	bfReq, err := buildResponsesRequest(bfCtx, translatedResponses{
		req:      mistralResponsesRequest(judgeResponsesBody),
		provider: bfschemas.Mistral,
		model:    "mistral-5-nano",
		cred:     domain.Credential{ProviderID: domain.ProviderMistral},
	})
	require.NoError(t, err)

	wire := bfopenai.ToOpenAIChatRequest(bfCtx, bfReq.ToChatRequest())
	require.NotNil(t, wire)
	sent, err := json.Marshal(wire)
	require.NoError(t, err)

	var upstreamBody struct {
		Tools []struct {
			Function struct {
				Name string `json:"name"`
			} `json:"function"`
		} `json:"tools"`
		ToolChoice string `json:"tool_choice"`
	}
	require.NoError(t, json.Unmarshal(sent, &upstreamBody), string(sent))
	require.Len(t, upstreamBody.Tools, 1, string(sent))
	assert.Equal(t, "answer", upstreamBody.Tools[0].Function.Name)
	assert.Equal(t, "any", upstreamBody.ToolChoice)
}

// @scenario "A Responses call to Mistral keeps the caller's instructions"
func TestMistral_InstructionsArriveAsTheFirstSystemMessage(t *testing.T) {
	upstream := newRecordedUpstream(t, http.StatusOK, mistralToolCallAnswer)
	router := newTestRouter(t)

	body := `{"model":"mistral/mistral-5-nano","instructions":"Answer only in French","input":[{"role":"developer","content":"Be brief."},{"role":"user","content":"Hi"}]}`
	_, err := router.Dispatch(context.Background(), mistralResponsesRequest(body), mistralCredAt(upstream.server.URL))
	require.NoError(t, err)

	_, sent, _, _ := upstream.snapshot()
	var upstreamBody struct {
		Messages []struct {
			Role    string `json:"role"`
			Content string `json:"content"`
		} `json:"messages"`
		Instructions any `json:"instructions"`
	}
	require.NoError(t, json.Unmarshal([]byte(sent), &upstreamBody), sent)
	require.Len(t, upstreamBody.Messages, 3, sent)
	assert.Equal(t, "system", upstreamBody.Messages[0].Role)
	assert.Equal(t, "Answer only in French", upstreamBody.Messages[0].Content)
	assert.Equal(t, "system", upstreamBody.Messages[1].Role)
	assert.Equal(t, "Be brief.", upstreamBody.Messages[1].Content)
	assert.Equal(t, "user", upstreamBody.Messages[2].Role)
	assert.Nil(t, upstreamBody.Instructions, sent)
}

// @scenario "A Responses call to Mistral refuses the fields a chat completion cannot carry"
func TestMistral_RefusesFieldsAChatCompletionCannotCarry(t *testing.T) {
	fields := map[string]string{
		"previous_response_id": `"resp_123"`,
		"conversation":         `"conv_123"`,
		"background":           `true`,
		"max_tool_calls":       `2`,
	}
	for name, value := range fields {
		t.Run(name, func(t *testing.T) {
			upstream := newRecordedUpstream(t, http.StatusOK, mistralToolCallAnswer)
			router := newTestRouter(t)
			body := fmt.Sprintf(`{"model":"mistral/mistral-5-nano","input":"hi",%q:%s}`, name, value)

			_, err := router.Dispatch(context.Background(), mistralResponsesRequest(body), mistralCredAt(upstream.server.URL))
			require.Error(t, err)
			assert.True(t, herr.IsCode(err, domain.ErrUnsupportedParameter), "got %v", err)
			assert.Contains(t, err.Error(), name)

			_, err = router.DispatchStream(context.Background(), mistralResponsesRequest(body), mistralCredAt(upstream.server.URL))
			assert.True(t, herr.IsCode(err, domain.ErrUnsupportedParameter), "stream: got %v", err)

			_, _, _, hits := upstream.snapshot()
			assert.Zero(t, hits, "a refused call never reaches Mistral")
		})
	}
}

// @scenario "A Responses call to Mistral refuses the fields a chat completion cannot carry"
func TestMistral_RefusesToolsChoicesAndStoredItemsAChatCompletionCannotCarry(t *testing.T) {
	lookup := `{"type":"function","name":"lookup","parameters":{"type":"object"}}`
	cases := map[string]struct {
		field string
		body  string
	}{
		"hosted tool":                   {"tools", `"input":"hi","tools":[` + lookup + `,{"type":"web_search"}]`},
		"hosted tool choice":            {"tool_choice", `"input":"hi","tools":[` + lookup + `],"tool_choice":{"type":"web_search_preview"}`},
		"allowed_tools choice":          {"tool_choice", `"input":"hi","tools":[` + lookup + `],"tool_choice":{"type":"allowed_tools","mode":"required","tools":[{"type":"function","name":"lookup"}]}`},
		"named choice matching no tool": {"tool_choice", `"input":"hi","tools":[` + lookup + `],"tool_choice":{"type":"function","name":"answer"}`},
		"named choice without a name":   {"tool_choice", `"input":"hi","tools":[` + lookup + `],"tool_choice":{"type":"function"}`},
		"stored prompt":                 {"prompt", `"input":"hi","prompt":{"id":"pmpt_123"}`},
		"item_reference input":          {"input", `"input":[{"type":"item_reference","id":"msg_123"},{"role":"user","content":"hi"}]`},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			upstream := newRecordedUpstream(t, http.StatusOK, mistralToolCallAnswer)
			router := newTestRouter(t)
			body := `{"model":"mistral/mistral-5-nano",` + tc.body + `}`

			_, err := router.Dispatch(context.Background(), mistralResponsesRequest(body), mistralCredAt(upstream.server.URL))
			require.Error(t, err)
			assert.True(t, herr.IsCode(err, domain.ErrUnsupportedParameter), "got %v", err)
			assert.Contains(t, err.Error(), "'"+tc.field+"'")

			_, err = router.DispatchStream(context.Background(), mistralResponsesRequest(body), mistralCredAt(upstream.server.URL))
			assert.True(t, herr.IsCode(err, domain.ErrUnsupportedParameter), "stream: got %v", err)

			_, _, _, hits := upstream.snapshot()
			assert.Zero(t, hits, "a refused call never reaches Mistral")
		})
	}
}

// A mode choice reaches Mistral as its string, in object form too: bifrost
// would turn an object choice into "any" and force a call the caller ruled out.
// @scenario "A Responses call to Mistral keeps the caller's tool_choice mode"
func TestMistral_ToolChoiceModesReachMistralAsStrings(t *testing.T) {
	cases := map[string]string{
		`"auto"`:              "auto",
		`"required"`:          "required",
		`"none"`:              "none",
		`{"type":"auto"}`:     "auto",
		`{"type":"none"}`:     "none",
		`{"type":"required"}`: "required",
	}
	for choice, want := range cases {
		t.Run(choice, func(t *testing.T) {
			upstream := newRecordedUpstream(t, http.StatusOK, mistralToolCallAnswer)
			router := newTestRouter(t)
			body := `{"model":"mistral/mistral-5-nano","input":"hi","tools":[{"type":"function","name":"lookup","parameters":{"type":"object"}}],"tool_choice":` + choice + `}`

			_, err := router.Dispatch(context.Background(), mistralResponsesRequest(body), mistralCredAt(upstream.server.URL))
			require.NoError(t, err)

			_, sent, _, hits := upstream.snapshot()
			require.Equal(t, 1, hits)
			var upstreamBody struct {
				Tools      []json.RawMessage `json:"tools"`
				ToolChoice json.RawMessage   `json:"tool_choice"`
			}
			require.NoError(t, json.Unmarshal([]byte(sent), &upstreamBody), sent)
			assert.Len(t, upstreamBody.Tools, 1, sent)
			assert.JSONEq(t, `"`+want+`"`, string(upstreamBody.ToolChoice), sent)
		})
	}
}
