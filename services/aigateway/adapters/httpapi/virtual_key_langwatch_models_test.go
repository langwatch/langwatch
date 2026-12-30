package httpapi

// Binds the gateway scenarios of specs/ai-gateway/virtual-key-langwatch-models.feature:
// a virtual key with LangWatch models switched on calls System One and Decisions, held
// to its budget, and nothing else of LangWatch's (ADR-270).

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// optedInBundle is a virtual key with an OpenAI provider whose config, refreshed after
// the key moved, serves the LangWatch models for trace project B. Its sign-in token
// still names project A.
func optedInBundle() *domain.Bundle {
	b := testBundle()
	b.ProjectID = "proj-a"
	b.Config.TraceProjectID = "proj-b"
	hosted := langWatchKeyBundle().Config.HostedModels
	for i := range hosted {
		if id := hosted[i].ID; id == "langwatch/instant-preview" || id == "langwatch/evals-preview" {
			b.Config.HostedModels = append(b.Config.HostedModels, hosted[i])
		}
	}
	return b
}

const decisionsLangWatchBody = `{"model":"langwatch/instant-preview","input":"Release the key?",` +
	`"choices":["yes","no"]}`

// @scenario "A virtual key with LangWatch models switched on calls System One"
func TestSystemOne_OptedInVirtualKey_GoesToTheDoorWithItsKeyID(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: optedInBundle(), hosted: hosted, provider: &countingProvider{}})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, domain.HostedModelsSystemOne, hosted.calls[0].Operation)
	assert.Equal(t, "vk-test", hosted.calls[0].VirtualKeyID)
}

// @scenario "A virtual key with LangWatch models switched on calls Decisions"
func TestDecisions_OptedInVirtualKey_GoesToTheDoor(t *testing.T) {
	hosted := ok200()
	provider := &countingProvider{}
	router := lwModelsRouter(lwModelsSetup{bundle: optedInBundle(), hosted: hosted, provider: provider})

	rec := lwCall(router, http.MethodPost, "/v1/decisions", decisionsLangWatchBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, domain.HostedModelsDecisions, hosted.calls[0].Operation)
	assert.Zero(t, provider.count(), "no provider receives a LangWatch model call")
}

// @scenario "The model list shows LangWatch models to a key with them switched on"
func TestModelsList_OptedInVirtualKey_ShowsLangWatchAndProviderModels(t *testing.T) {
	listed := listModels(t, lwModelsRouter(lwModelsSetup{bundle: optedInBundle(), provider: &countingProvider{}}))

	assert.Contains(t, listed, "langwatch/instant-preview")
	assert.Contains(t, listed, "langwatch/evals-preview")
	assert.Contains(t, listed, "gpt-5-mini", "the key's own provider models stay listed")
	assert.NotContains(t, listed, "langwatch/pii-redaction-1", "PII stays on LangWatch API keys")
}

// @scenario "A virtual key at its budget is refused before any model runs"
func TestSystemOne_OptedInVirtualKeyAtItsBudget_IsRefusedBeforeTheDoor(t *testing.T) {
	hosted := ok200()
	spent := &mockBudget{precheckFn: func(context.Context, *domain.Bundle) (domain.BudgetDecision, error) {
		return domain.BudgetDecision{Verdict: domain.BudgetBlock}, nil
	}}
	router := buildRouter(
		app.WithAuth(&mockAuth{resolveFn: func(context.Context, string) (*domain.Bundle, error) {
			return optedInBundle(), nil
		}}),
		app.WithHostedServices(hosted),
		app.WithBudget(spent),
	)

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	assert.Equal(t, http.StatusPaymentRequired, rec.Code, rec.Body.String())
	assert.Equal(t, "budget_exceeded", errorCode(t, rec), rec.Body.String())
	assert.Empty(t, hosted.calls, "the door is not asked")
}

// @scenario "A virtual key's PII calls stay refused"
func TestPII_OptedInVirtualKey_IsRefused(t *testing.T) {
	for _, path := range []string{"/v1/pii/detect", "/v1/pii/redact"} {
		hosted := ok200()
		router := lwModelsRouter(lwModelsSetup{bundle: optedInBundle(), hosted: hosted})

		rec := lwCall(router, http.MethodPost, path, `{"text":"Call Ada on 555-0100"}`)

		assert.Equal(t, string(domain.ErrModelNotAllowed), errorCode(t, rec), path+": "+rec.Body.String())
		assert.Empty(t, hosted.calls, path+": the door is not asked")
	}
}

// @scenario "A key moved to another project calls with the project its config names"
func TestSystemOne_OptedInVirtualKeyMovedProject_CallsWithTheConfigProject(t *testing.T) {
	hosted := ok200()
	router := lwModelsRouter(lwModelsSetup{bundle: optedInBundle(), hosted: hosted})

	rec := lwCall(router, http.MethodPost, "/v1/systemone", systemOneBody)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Len(t, hosted.calls, 1)
	assert.Equal(t, "proj-b", hosted.calls[0].ProjectID)
}
