package httpapi

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/adapters/modelresolver"
	"github.com/langwatch/langwatch/services/aigateway/adapters/providers"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// @scenario "a provider that closes before the first event fails the stream"
func TestStream_ProviderClosesBeforeFirstEvent(t *testing.T) {
	var called atomic.Bool
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		called.Store(true)
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()
	bf, err := providers.NewBifrostRouter(t.Context(), providers.BifrostOptions{
		Logger:           zap.NewNop(),
		OpenAIBackendURL: backend.URL,
	})
	require.NoError(t, err)
	defer bf.Close()

	for _, tc := range []struct {
		provider    domain.ProviderID
		model, path string
	}{
		{domain.ProviderOpenAI, "gpt-5-mini", "/v1/responses"},
		{domain.ProviderAnthropic, "claude-haiku-5-5", "/v1/responses"},
		{domain.ProviderCustom, "local", "/v1/responses"},
		{domain.ProviderOpenAI, "gpt-5-mini", "/v1/messages"},
		{domain.ProviderCustom, "local", "/v1/messages"},
		{domain.ProviderAnthropic, "claude-haiku-5-5", "/v1/messages"},
		{domain.ProviderOpenAI, "gpt-5-mini", "/v1/chat/completions"},
		{domain.ProviderAnthropic, "claude-haiku-5-5", "/v1/chat/completions"},
		{domain.ProviderCustom, "local", "/v1/chat/completions"},
	} {
		t.Run(string(tc.provider)+tc.path, func(t *testing.T) {
			b := testBundle()
			b.Credentials = []domain.Credential{{
				ID: "cred-" + string(tc.provider), ProviderID: tc.provider, APIKey: "sk-test",
			}}
			if tc.provider != domain.ProviderOpenAI {
				b.Credentials[0].Extra = map[string]string{"base_url": backend.URL}
			}
			auth := &mockAuth{resolveFn: func(context.Context, string) (*domain.Bundle, error) { return b, nil }}
			spend := &spendLedger{}
			router := buildRouter(
				app.WithAuth(auth), app.WithProviders(bf), app.WithModels(modelresolver.New()),
				app.WithSpend(spend), app.WithLogger(zap.NewNop()),
			)
			gateway := httptest.NewServer(router)
			defer gateway.Close()

			payload := `"messages":[{"role":"user","content":"hi"}],"max_tokens":64`
			if tc.path == "/v1/responses" {
				payload = `"input":"hi"`
			}
			body := fmt.Sprintf(`{"model":"%s/%s","stream":true,%s}`, tc.provider, tc.model, payload)
			ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(ctx, http.MethodPost, gateway.URL+tc.path, strings.NewReader(body))
			require.NoError(t, err)
			req.Header.Set("Authorization", "Bearer vk-lw-test")
			req.Header.Set("Content-Type", "application/json")
			resp, err := gateway.Client().Do(req)
			require.NoError(t, err)
			defer resp.Body.Close()
			data, err := io.ReadAll(resp.Body)
			require.NoError(t, err)
			require.True(t, called.Swap(false), "the provider must receive the request")
			if resp.StatusCode == http.StatusOK {
				assert.Contains(t, string(data), "event: error")
			} else {
				assert.Equal(t, http.StatusBadGateway, resp.StatusCode, "%s", data)
				assert.NotEmpty(t, gjson.GetBytes(data, "error.message").String())
			}
			confirms, fails := spend.settled(t)
			assert.Empty(t, confirms)
			require.Len(t, fails, 1)
			assert.Zero(t, fails[0].Usage)
		})
	}
}

// @scenario "a chat stream with only a finish reason succeeds"
func TestStream_ChatFinishWithoutContent(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, `data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n")
	}))
	defer backend.Close()

	spend := &spendLedger{}
	rec := httptest.NewRecorder()
	openAILaneRouter(t, backend.URL, app.WithSpend(spend)).ServeHTTP(rec, openAIChatRequest(true))

	require.Equal(t, http.StatusOK, rec.Code)
	assert.Contains(t, rec.Body.String(), `"finish_reason":"stop"`)
	confirms, fails := spend.settled(t)
	assert.Empty(t, fails)
	assert.Len(t, confirms, 1)
}
