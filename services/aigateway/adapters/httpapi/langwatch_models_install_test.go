package httpapi

// Binds the install scenarios of
// specs/self-hosting/connected-services/managed-models-provider.feature for
// LangWatch's own models reached through the licence (ADR-271 decision 7).

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// installBundle is a virtual key on a connected install: its config lists
// LangWatch's models, and with Connect's managed models on it also holds the
// langwatch provider slot that reaches LangWatch with the licence.
func installBundle(withLangWatchSlot bool) *domain.Bundle {
	b := langWatchKeyBundle()
	b.LangWatchModelsOnly = false
	b.Config.TraceProjectID = "install-project"
	b.Credentials = nil
	if withLangWatchSlot {
		b.Credentials = []domain.Credential{
			{ID: "connect-langwatch", ProviderID: domain.ProviderLangWatch, Models: []string{}},
		}
	}
	return b
}

// @scenario "The install's System One call for a LangWatch model is forwarded to LangWatch"
func TestSystemOne_InstallKeyWithLangWatchSlot_IsForwardedToLangWatch(t *testing.T) {
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: installBundle(true), hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Empty(t, hosted.calls, "the install's own models door is not asked")
	assert.Equal(t, []domain.ProviderID{domain.ProviderLangWatch}, provider.dispatchedTo())
}

// @scenario "The install's Decisions call for a LangWatch model is forwarded to LangWatch"
func TestDecisions_InstallKeyWithLangWatchSlot_IsForwardedToLangWatch(t *testing.T) {
	body := `{"model":"langwatch/evals-preview","input":"Thanks!","decisions":[{"id":"q1","question":"Is it polite?"}]}`
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: installBundle(true), hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/decisions", body)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Empty(t, hosted.calls, "the install's own models door is not asked")
	assert.Equal(t, []domain.ProviderID{domain.ProviderLangWatch}, provider.dispatchedTo())
}

// @scenario "Without the langwatch provider a System One call stays on the install"
func TestSystemOne_InstallKeyWithoutLangWatchSlot_StaysOnTheModelsDoor(t *testing.T) {
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: installBundle(false), hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, domain.HostedModelsSystemOne, hosted.calls[0].Operation)
	assert.Zero(t, provider.count())
}

// @scenario "The install refuses a retry key on a LangWatch model call it would forward"
func TestInstallForward_RefusesAnIdempotencyKeyOnEveryRoute(t *testing.T) {
	const schema = `"response_format":{"type":"json_schema","json_schema":{"name":"v","schema":{"type":"object"}}}`
	for _, tc := range []struct{ name, path, body string }{
		{name: "System One", path: "/v1/systemone", body: systemOneBody},
		{name: "Decisions", path: "/v1/decisions", body: `{"model":"langwatch/evals-preview","input":"Thanks!","questions":[{"type":"predicate","name":"polite","instructions":"Is it polite?"}]}`},
		{name: "chat completions", path: "/v1/chat/completions", body: `{"model":"langwatch/evals-preview","messages":[{"role":"user","content":"Thanks!"}],` + schema + `}`},
		{name: "Responses", path: "/v1/responses", body: `{"model":"langwatch/evals-preview","input":"Thanks!","text":{"format":{"type":"json_schema","name":"v","schema":{"type":"object"}}}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			provider := &countingProvider{}
			router := lwModelsRouter(lwModelsSetup{bundle: installBundle(true), hosted: ok200(), provider: provider})

			rec := lwCall(router, http.MethodPost, tc.path, tc.body, "Idempotency-Key", "retry-1")

			assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec), rec.Body.String())
			assert.Zero(t, provider.count(), "a retry would be charged again, so nothing is sent")
		})
	}
}

// @scenario "The install refuses a retry key on a LangWatch model call it would forward"
func TestInstallForward_ProviderModelKeepsItsIdempotencyKey(t *testing.T) {
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: installBundle(true), hosted: ok200(), provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/chat/completions",
		`{"model":"langwatch/gpt-5-mini","messages":[{"role":"user","content":"hi"}]}`, "Idempotency-Key", "retry-1")

	assert.NotEqual(t, string(domain.ErrOperationUnsupported), errorCode(t, rec), rec.Body.String())
}
