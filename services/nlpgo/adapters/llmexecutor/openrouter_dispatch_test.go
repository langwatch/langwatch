package llmexecutor_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/dispatcher"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/dispatcheradapter"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/llmexecutor"
	"github.com/langwatch/langwatch/services/nlpgo/app"
)

// openRouterCall is what the OpenRouter stand-in saw.
type openRouterCall struct {
	path          string
	authorization string
	model         string
}

// openRouterStandIn answers like OpenRouter's OpenAI-compatible API, with
// status and body as given, and records the call.
func openRouterStandIn(t *testing.T, status int, body string) (*httptest.Server, *openRouterCall) {
	t.Helper()
	seen := &openRouterCall{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var req struct {
			Model string `json:"model"`
		}
		_ = json.Unmarshal(raw, &req)
		seen.path = r.URL.Path
		seen.authorization = r.Header.Get("Authorization")
		seen.model = req.Model
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv, seen
}

// executorOnRealDispatcher is the executor wired as nlpgo wires it: the
// in-process gateway dispatcher behind the dispatcher adapter.
func executorOnRealDispatcher(t *testing.T) *llmexecutor.Executor {
	t.Helper()
	disp, err := dispatcher.New(context.Background(), dispatcher.Options{Logger: zap.NewNop()})
	require.NoError(t, err)
	t.Cleanup(disp.Close)
	return llmexecutor.New(dispatcheradapter.New(disp))
}

// openRouterRequest is a playground run for a project whose model provider
// is OpenRouter, as the app hands it to the engine.
func openRouterRequest(apiBase string) app.LLMRequest {
	return app.LLMRequest{
		Provider: "openrouter",
		Model:    "anthropic/claude-haiku-4.5",
		Messages: []app.ChatMessage{{Role: "user", Content: "hello"}},
		LiteLLMParams: map[string]any{
			"api_key":  "sk-or-acme",
			"api_base": apiBase,
		},
		ProjectID: "proj_acme",
	}
}

// @scenario "A prompt run for an OpenRouter project reaches OpenRouter with the project's key"
// @scenario "An OpenRouter account's own refusal is named in the playground"
func TestExecute_OpenRouterProject(t *testing.T) {
	t.Run("when OpenRouter answers, the run returns its reply", func(t *testing.T) {
		srv, seen := openRouterStandIn(t, http.StatusOK, `{
			"id":"gen-1",
			"choices":[{"index":0,"message":{"role":"assistant","content":"hi from openrouter"},"finish_reason":"stop"}],
			"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}
		}`)

		resp, err := executorOnRealDispatcher(t).Execute(context.Background(), openRouterRequest(srv.URL+"/api/v1"))

		require.NoError(t, err)
		assert.Equal(t, "hi from openrouter", resp.Content)
		assert.Equal(t, "/api/v1/chat/completions", seen.path)
		assert.Equal(t, "Bearer sk-or-acme", seen.authorization)
		assert.Equal(t, "anthropic/claude-haiku-4.5", seen.model)
	})

	t.Run("when the OpenRouter account refuses the call, its reason reaches the user", func(t *testing.T) {
		srv, _ := openRouterStandIn(t, http.StatusNotFound,
			`{"error":{"message":"This workspace is restricted to BYOK capacity","code":404}}`)

		_, err := executorOnRealDispatcher(t).Execute(context.Background(), openRouterRequest(srv.URL+"/api/v1"))

		var gwErr *llmexecutor.GatewayHTTPError
		require.ErrorAs(t, err, &gwErr)
		assert.Equal(t, http.StatusNotFound, gwErr.StatusCode)
		assert.Contains(t, err.Error(), "openrouter: ")
		assert.Contains(t, err.Error(), "This workspace is restricted to BYOK capacity")
	})
}
