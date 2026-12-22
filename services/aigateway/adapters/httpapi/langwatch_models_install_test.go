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

// @scenario "The install's System One call for a LangWatch model is forwarded to LangWatch"
func TestSystemOne_InstallForward_RefusesAnIdempotencyKey(t *testing.T) {
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: installBundle(true), hosted: ok200(), provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody, "Idempotency-Key", "retry-1")

	assert.Equal(t, string(domain.ErrOperationUnsupported), errorCode(t, rec), rec.Body.String())
	assert.Zero(t, provider.count(), "a retry would be charged again, so nothing is sent")
}
