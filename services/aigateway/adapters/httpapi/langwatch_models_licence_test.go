package httpapi

// Binds the Cloud gateway scenarios of
// specs/self-hosting/connected-services/managed-models-provider.feature for
// LangWatch's own models reached with a licence (ADR-271).

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// licenceBundle is a licence token's managed key as the config of an entitled
// licence serves it: Instant, Evals and Judge, never PII Redaction.
func licenceBundle(services ...string) *domain.Bundle {
	b := langWatchKeyBundle()
	b.LangWatchModelsOnly = false
	b.ConnectServices = append([]string{}, services...)
	b.Config.TraceProjectID = "home-project"
	b.Config.HostedModels = b.Config.HostedModels[:3]
	return b
}

// @scenario "A licence key's System One call reaches the models door"
func TestSystemOne_LicenceKey_LangWatchModel_GoesToTheModelsDoor(t *testing.T) {
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{
		bundle: licenceBundle(domain.ConnectServiceManagedModels), hosted: hosted, provider: provider,
	})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, domain.HostedModelsSystemOne, hosted.calls[0].Operation)
	assert.Equal(t, "home-project", hosted.calls[0].ProjectID, "charged to the licence's home project")
	assert.Zero(t, provider.count())
}

// @scenario "A licence key's chat call for a LangWatch model reaches the models door"
func TestChat_LicenceKey_LangWatchModel_GoesToTheModelsDoor(t *testing.T) {
	body := `{"model":"langwatch/judge-preview","messages":[{"role":"user","content":"hi"}]}`
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{
		bundle: licenceBundle(domain.ConnectServiceManagedModels), hosted: hosted, provider: provider,
	})

	rec := lwCall(router, http.MethodPost, "/v1/chat/completions", body)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, domain.HostedModelsChat, hosted.calls[0].Operation)
	assert.Zero(t, provider.count(), "no provider is called")
}

// @scenario "A licence key's chat call for a LangWatch model reaches the models door"
func TestResponses_LicenceKey_LangWatchModel_GoesToTheModelsDoor(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{
		bundle: licenceBundle(domain.ConnectServiceManagedModels), hosted: hosted, provider: &countingProvider{},
	})

	rec := lwCall(router, http.MethodPost, "/v1/responses", lwResponsesBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, domain.HostedModelsResponses, hosted.calls[0].Operation)
}

// @scenario "A licence key never calls PII Redaction through the licence"
func TestPII_LicenceKey_IsRefusedAsModelNotAllowed(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{
		bundle: licenceBundle(domain.ConnectServiceManagedModels), hosted: hosted, provider: &countingProvider{},
	})

	rec := lwCall(router, http.MethodPost, "/v1/pii/redact", `{"text":"Call Ana on 555-0100"}`)

	assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec), rec.Body.String())
	assert.Empty(t, hosted.calls)
}

// @scenario "A license without the managed models entitlement is refused"
func TestSystemOne_UnentitledLicence_IsRefusedAsNotEntitled(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{
		bundle: licenceBundle("instant_evals"), hosted: hosted, provider: &countingProvider{},
	})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	assert.Equal(t, string(domain.ErrConnectServiceNotEntitled), errorCode(t, rec), rec.Body.String())
	assert.Empty(t, hosted.calls, "LangWatch is not called")
}

// @scenario "A licence key's chat call for a LangWatch model reaches the models door"
func TestChat_LicenceKey_VendorModelUnderLangWatchPrefix_KeepsItsProviderRoute(t *testing.T) {
	body := `{"model":"langwatch/gpt-5-mini","messages":[{"role":"user","content":"hi"}]}`
	hosted := ok200()
	provider := &countingProvider{}
	bundle := licenceBundle(domain.ConnectServiceManagedModels)
	bundle.Credentials = []domain.Credential{
		{ID: "langwatch_managed", ProviderID: domain.ProviderLangWatch, Models: []string{}},
	}
	router := lwModelsRouter(lwModelsSetup{bundle: bundle, hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/chat/completions", body)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Empty(t, hosted.calls, "a model the licence's config does not serve never reaches the models door")
	assert.Equal(t, []domain.ProviderID{domain.ProviderLangWatch}, provider.dispatchedTo(),
		"it is dispatched to the shared providers' slot as before")
}
