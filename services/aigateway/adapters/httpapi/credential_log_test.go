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

// logsOfChatCall sends one chat call on cred through the served router, with
// upstream as OpenAI's own address, and returns every line it logged.
func logsOfChatCall(t *testing.T, upstream *httptest.Server, cred domain.Credential, req *http.Request) *observer.ObservedLogs {
	t.Helper()
	bf, err := providers.NewBifrostRouter(context.Background(), providers.BifrostOptions{
		Logger: zap.NewNop(), OpenAIBackendURL: upstream.URL, AllowedEndpointHosts: []string{"127.0.0.1"},
	})
	require.NoError(t, err)
	t.Cleanup(bf.Close)

	bundle := testBundle()
	bundle.OrganizationID = "organization-1"
	bundle.Credentials = []domain.Credential{cred}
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
			upstream := upstreamStub(tc.status, tc.body, nil)
			t.Cleanup(upstream.Close)
			cred := domain.Credential{ID: "platform-openai", ProviderID: domain.ProviderOpenAI, APIKey: "sk-test"}
			logs := logsOfChatCall(t, upstream, cred, openAIChatRequest(false))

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

// requireSameCredentialOnBothLines checks the access line and the failure line
// of one failed call, and returns the failure line's fields.
func requireSameCredentialOnBothLines(t *testing.T, logs *observer.ObservedLogs, provider, credentialID string) map[string]any {
	t.Helper()
	var last map[string]any
	for _, message := range []string{"request_completed", "gateway_request_failed"} {
		lines := logs.FilterMessage(message).All()
		require.Len(t, lines, 1, message)
		last = lines[0].ContextMap()
		assert.Equal(t, provider, last["provider"], message)
		assert.Equal(t, credentialID, last["credential_id"], message)
	}
	return last
}

// @scenario "A credential that fails before the call is sent is named too"
func TestRequestLogsNameACredentialThatWasNeverSent(t *testing.T) {
	upstream := upstreamStub(http.StatusOK, "{}", nil)
	t.Cleanup(upstream.Close)
	cred := domain.Credential{ID: "platform-vertex", ProviderID: domain.ProviderVertex, Extra: map[string]string{
		"project_id": "p1", "region": "us-central1",
		"auth_credentials": `{"type":"service_account","client_email":"a@example.com","private_key":"broken"}`,
	}}
	req := chatRequest("vertex/gemini-2.5-flash", false)

	failed := requireSameCredentialOnBothLines(t, logsOfChatCall(t, upstream, cred, req), "vertex", "platform-vertex")
	assert.Equal(t, "provider_credential_invalid", failed["code"])
}

// @scenario "Both log lines give the provider the name of its credential"
func TestRequestLogsKeepTheProviderNameBehindABaseURL(t *testing.T) {
	upstream := upstreamStub(http.StatusPaymentRequired, `{"error":{"message":"payment required"}}`, nil)
	t.Cleanup(upstream.Close)
	cred := domain.Credential{
		ID: "platform-openai", ProviderID: domain.ProviderOpenAI, APIKey: "sk-test",
		Extra: map[string]string{"base_url": upstream.URL},
	}
	for name, stream := range map[string]bool{"streamed": true, "not streamed": false} {
		t.Run(name, func(t *testing.T) {
			requireSameCredentialOnBothLines(t, logsOfChatCall(t, upstream, cred, openAIChatRequest(stream)), "openai", "platform-openai")
		})
	}
}
