package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
	"github.com/langwatch/langwatch/pkg/health"
	"github.com/langwatch/langwatch/services/aigateway/adapters/providers"
	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// logsOfChatCall sends one chat call through the served router to an upstream
// that answers with status and body, and returns every line it logged.
func logsOfChatCall(t *testing.T, status int, body string) *observer.ObservedLogs {
	t.Helper()
	upstream := upstreamStub(status, body, nil)
	t.Cleanup(upstream.Close)
	bf, err := providers.NewBifrostRouter(context.Background(), providers.BifrostOptions{
		Logger: zap.NewNop(), OpenAIBackendURL: upstream.URL,
	})
	require.NoError(t, err)
	t.Cleanup(bf.Close)

	bundle := testBundle()
	bundle.OrganizationID = "organization-1"
	bundle.Credentials[0].ID = "platform-openai"
	core, logs := observer.New(zap.InfoLevel)
	reg := health.New("test")
	reg.MarkStarted()
	router := NewRouter(RouterDeps{
		App: app.New(
			app.WithAuth(&mockAuth{resolveFn: func(context.Context, string) (*domain.Bundle, error) { return bundle, nil }}),
			app.WithProviders(bf),
			app.WithLogger(zap.NewNop()),
		),
		Logger: zap.New(core),
		Health: reg,
	})
	req := openAIChatRequest(false)
	router.ServeHTTP(httptest.NewRecorder(), req.WithContext(clog.Set(req.Context(), zap.New(core))))
	return logs
}

// @scenario "Request logs name the credential a provider answered"
func TestRequestLogsNameTheCredentialOfTheProvider(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
	}{
		{"answered", http.StatusOK, `{"id":"c1","object":"chat.completion","model":"gpt-5-mini","choices":[{"index":0,"message":{"role":"assistant","content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}`},
		{"out of credit", http.StatusPaymentRequired, `{"error":{"message":"payment required","code":"2308"}}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			logs := logsOfChatCall(t, tc.status, tc.body)

			completed := logs.FilterMessage("request_completed").All()
			require.Len(t, completed, 1)
			fields := completed[0].ContextMap()
			assert.Equal(t, int64(tc.status), fields["status"])
			assert.Equal(t, "organization-1", fields["organization_id"])
			assert.Equal(t, "openai", fields["provider"])
			assert.Equal(t, "platform-openai", fields["credential_id"])

			failed := logs.FilterMessage("gateway_request_failed").All()
			if tc.status == http.StatusOK {
				assert.Empty(t, failed)
				return
			}
			require.Len(t, failed, 1)
			refusal := failed[0].ContextMap()
			assert.Equal(t, "platform-openai", refusal["credential_id"])
			assert.Equal(t, "organization-1", refusal["organization_id"])
			assert.Equal(t, "account_exhausted", refusal["provider_error_cause"])
		})
	}
}
