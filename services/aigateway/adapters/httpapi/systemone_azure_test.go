package httpapi

// Binds the Azure rule of specs/ai-gateway/systemone-endpoint.feature: POST
// /v1/systemone through the real provider dispatch, against a local server
// standing in for an Azure AI resource that serves Microsoft's decision models.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/app"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const azureSystemOneAnswer = `{"model":"decision-1.1","answers":{"in_policy":{"type":"noul","noul":0.97}},` +
	`"usage":{"input_tokens":412,"output_tokens":0}}`

const azureSystemOneRequest = `{"model":"azure/decision-1.1","state":"Refund requested 12 days after delivery.",` +
	`"questions":{"in_policy":{"type":"noul","instructions":"Is the refund within a 30-day policy?"}}}`

const azureSystemOneRoute = "/providers/microsoft/v1/systemone"

// @scenario "A System One call on an Azure credential goes to the resource's Microsoft models route"
func TestSystemOne_Azure_RelayedAndMetered(t *testing.T) {
	resource := newDecisionsVendor(t, http.StatusOK, azureSystemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{azureCred(resource.server.URL, nil)}})

	rec := postSystemOne(t, gw, "/v1/systemone", azureSystemOneRequest)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.JSONEq(t, azureSystemOneAnswer, rec.Body.String(), "the answer reaches the caller as Azure wrote it")

	path, auth, body, hits := resource.snapshot()
	require.Equal(t, 1, hits)
	assert.Equal(t, azureSystemOneRoute, path)
	apiKey, query := resource.azureCall()
	assert.Equal(t, "az-real-resource-key", apiKey, "Azure takes the resource key in the api-key header")
	assert.Empty(t, auth, "the virtual key never reaches Azure")
	assert.Empty(t, query, "the route takes no api-version")
	assert.Equal(t, "decision-1.1", gjson.Get(body, "model").String(), "the deployment name goes in the model field")
	assert.Equal(t, "Refund requested 12 days after delivery.", gjson.Get(body, "state").String())
	assert.True(t, gjson.Get(body, "questions.in_policy").Exists(), "the questions go upstream unchanged")

	confirms, fails := gw.spend.settled(t)
	require.Len(t, confirms, 1, "fails: %+v", fails)
	assert.Equal(t, 412, confirms[0].Usage.PromptTokens)
	assert.Equal(t, 0, confirms[0].Usage.CompletionTokens)
	assert.Equal(t, "decision-1.1", confirms[0].Model)
	assert.Equal(t, string(domain.RequestTypeSystemOne), confirms[0].Attribution.RequestType)
}

// @scenario "An Azure deployment named apart from the decision model is what the resource is asked for"
func TestSystemOne_Azure_MappedDeploymentIsSent(t *testing.T) {
	resource := newDecisionsVendor(t, http.StatusOK, azureSystemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{
		azureCred(resource.server.URL, map[string]string{"Microsoft-Decision-1.1": "decider-eu"}),
	}})

	rec := postSystemOne(t, gw, "/v1/systemone",
		strings.Replace(azureSystemOneRequest, "azure/decision-1.1", "azure/Microsoft-Decision-1.1", 1))

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	_, _, body, hits := resource.snapshot()
	require.Equal(t, 1, hits)
	assert.Equal(t, "decider-eu", gjson.Get(body, "model").String())
	confirms, _ := gw.spend.settled(t)
	require.Len(t, confirms, 1)
	assert.Equal(t, "Microsoft-Decision-1.1", confirms[0].Model, "spend is recorded under the model, not the deployment")
}

// @scenario "An exhausted budget blocks a System One call before the provider"
func TestSystemOne_Azure_BudgetBlockStopsBeforeTheResource(t *testing.T) {
	resource := newDecisionsVendor(t, http.StatusOK, azureSystemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{
		creds: []domain.Credential{azureCred(resource.server.URL, nil)},
		budget: app.WithBudget(&mockBudget{precheckFn: func(context.Context, *domain.Bundle) (domain.BudgetDecision, error) {
			return domain.BudgetDecision{Verdict: domain.BudgetBlock}, nil
		}}),
	})

	rec := postSystemOne(t, gw, "/v1/systemone", azureSystemOneRequest)

	assert.Equal(t, http.StatusPaymentRequired, rec.Code, rec.Body.String())
	_, _, _, hits := resource.snapshot()
	assert.Equal(t, 0, hits)
}

// @scenario "An Azure error on a System One call keeps its status"
func TestSystemOne_Azure_ErrorKeepsItsStatus(t *testing.T) {
	cases := map[string]struct {
		status int
		body   string
	}{
		"unknown deployment": {http.StatusNotFound, `{"error":{"code":"DeploymentNotFound","message":"The API deployment for this resource does not exist."}}`},
		"refused key":        {http.StatusUnauthorized, `{"error":{"code":"401","message":"Access denied due to invalid subscription key."}}`},
		"rate limited":       {http.StatusTooManyRequests, `{"error":{"code":"RateLimitReached","message":"Retry later."}}`},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			resource := newDecisionsVendor(t, tc.status, tc.body)
			gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{azureCred(resource.server.URL, nil)}})

			rec := postSystemOne(t, gw, "/v1/systemone", azureSystemOneRequest)

			assert.Equal(t, tc.status, rec.Code, rec.Body.String())
			assert.Equal(t, gjson.Get(tc.body, "error.code").String(), gjson.Get(rec.Body.String(), "error.code").String(), rec.Body.String())
			confirms, _ := gw.spend.settled(t)
			assert.Empty(t, confirms, "a refused call is not confirmed spend")
		})
	}
}

// @scenario "An Azure credential missing its key or endpoint is refused before a call"
func TestSystemOne_Azure_IncompleteCredentialIsRefused(t *testing.T) {
	resource := newDecisionsVendor(t, http.StatusOK, azureSystemOneAnswer)
	noKey := azureCred(resource.server.URL, nil)
	noKey.APIKey = " "
	for name, cred := range map[string]domain.Credential{"no key": noKey, "no endpoint": azureCred("", nil)} {
		t.Run(name, func(t *testing.T) {
			gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{cred}})

			rec := postSystemOne(t, gw, "/v1/systemone", azureSystemOneRequest)

			assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			assert.Equal(t, string(domain.ErrProviderConfigInvalid), gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
			_, _, _, hits := resource.snapshot()
			assert.Equal(t, 0, hits)
		})
	}
}

// @scenario "A System One call never follows a redirect"
func TestSystemOne_Azure_RedirectIsNotFollowed(t *testing.T) {
	elsewhere := newDecisionsVendor(t, http.StatusOK, azureSystemOneAnswer)
	redirecting := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, elsewhere.server.URL+azureSystemOneRoute, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(redirecting.Close)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{azureCred(redirecting.URL, nil)}})

	rec := postSystemOne(t, gw, "/v1/systemone", azureSystemOneRequest)

	assert.GreaterOrEqual(t, rec.Code, 400, rec.Body.String())
	_, _, _, hits := elsewhere.snapshot()
	assert.Equal(t, 0, hits, "the resource key must never reach the redirect's target")
}

// @scenario "A provider prefix pins a System One call when the key holds both TypeSafe and Azure"
func TestSystemOne_ProviderPrefixPinsTheVendor(t *testing.T) {
	for name, wantAzure := range map[string]bool{"azure/decision-1.1": true, "typesafe/jev-1.14.0": false} {
		t.Run(name, func(t *testing.T) {
			resource := newDecisionsVendor(t, http.StatusOK, azureSystemOneAnswer)
			typeSafe := newDecisionsVendor(t, http.StatusOK, systemOneAnswer)
			gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{
				typeSafeCred(typeSafe.server.URL), azureCred(resource.server.URL, nil),
			}})

			rec := postSystemOne(t, gw, "/v1/systemone", strings.Replace(azureSystemOneRequest, "azure/decision-1.1", name, 1))

			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			hit, idle := typeSafe, resource
			if wantAzure {
				hit, idle = resource, typeSafe
			}
			_, _, _, hits := hit.snapshot()
			assert.Equal(t, 1, hits)
			_, _, _, idleHits := idle.snapshot()
			assert.Equal(t, 0, idleHits, "the other vendor never receives the call")
		})
	}
}

// @scenario "A System One call naming a model no alias resolves is refused before the provider"
func TestSystemOne_Azure_UndeclaredBareModelIsRefused(t *testing.T) {
	resource := newDecisionsVendor(t, http.StatusOK, azureSystemOneAnswer)
	gw := newSystemOneGateway(t, systemOneSetup{creds: []domain.Credential{azureCred(resource.server.URL, nil)}})

	rec := postSystemOne(t, gw, "/v1/systemone", strings.Replace(azureSystemOneRequest, "azure/decision-1.1", "decision-1.1", 1))

	assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	assert.Equal(t, string(domain.ErrModelNotRecognized), gjson.Get(rec.Body.String(), "error.type").String(), rec.Body.String())
	_, _, _, hits := resource.snapshot()
	assert.Equal(t, 0, hits)
}
