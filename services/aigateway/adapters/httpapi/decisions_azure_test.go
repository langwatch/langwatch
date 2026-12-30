package httpapi

// Binds the Azure OpenAI rule of specs/ai-gateway/decisions-endpoint.feature:
// POST /v1/decisions through the real Bifrost dispatch, against a local server
// standing in for an Azure OpenAI resource. The answer below is the shape
// Azure's /openai/v1/decisions returns for gpt-6-luna.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

const azureDecisionsAnswer = `{"id":"dec_01","object":"decision","model":"gpt-6-luna",` +
	`"answers":[{"type":"choice","name":"release","choice":"deny",` +
	`"probabilities":[{"value":"allow","probability":0.2},{"value":"deny","probability":0.8}]},` +
	`{"type":"predicate","name":"requester_backs_it","probability":0.3}],` +
	`"usage":{"input_tokens":477,"output_tokens":0,"total_tokens":477}}`

func azureCred(endpoint string, deployments map[string]string) domain.Credential {
	return domain.Credential{
		ID:            "cred-azure",
		ProviderID:    domain.ProviderAzure,
		APIKey:        "az-real-resource-key",
		Extra:         map[string]string{"endpoint": endpoint, "api_version": "2025-04-01-preview"},
		DeploymentMap: deployments,
	}
}

// @scenario "A decisions call on an Azure OpenAI credential goes to the resource's v1 Decisions route"
func TestDecisions_Azure_RelayedToTheResource(t *testing.T) {
	for name, model := range map[string]string{"azure prefix": "azure/gpt-6-luna", "bare model": "gpt-6-luna"} {
		t.Run(name, func(t *testing.T) {
			resource := newDecisionsVendor(t, http.StatusOK, azureDecisionsAnswer)
			stock := newDecisionsVendor(t, http.StatusOK, decisionsAnswer)
			gw := newDecisionsGateway(t, decisionsSetup{
				vendor: stock,
				creds:  []domain.Credential{azureCred(resource.server.URL, nil)},
			})

			rec := gw.post(t, strings.Replace(decisionsRequest, "openai/gpt-6-luna", model, 1))

			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			assert.JSONEq(t, azureDecisionsAnswer, rec.Body.String(), "the answer reaches the caller as Azure wrote it")

			path, auth, body, hits := resource.snapshot()
			require.Equal(t, 1, hits, "the call reaches the Azure resource")
			assert.Equal(t, "/openai/v1/decisions", path)
			apiKey, query := resource.azureCall()
			assert.Equal(t, "az-real-resource-key", apiKey, "Azure takes the resource key in the api-key header")
			assert.Empty(t, auth, "the virtual key never reaches Azure")
			assert.NotContains(t, query, "api-version", "the v1 API takes no api-version")
			assert.Equal(t, "gpt-6-luna", gjson.Get(body, "model").String(), "the deployment defaults to the model id")
			assert.Equal(t, 2, int(gjson.Get(body, "questions.#").Int()), "the questions go upstream unchanged")
			_, _, _, stockHits := stock.snapshot()
			assert.Equal(t, 0, stockHits, "OpenAI is never called for an Azure credential")

			confirms, fails := gw.spend.settled(t)
			require.Len(t, confirms, 1, "fails: %+v", fails)
			assert.Equal(t, 477, confirms[0].Usage.PromptTokens)
			assert.Equal(t, 0, confirms[0].Usage.CompletionTokens)
			assert.Equal(t, "gpt-6-luna", confirms[0].Model)
		})
	}
}

// @scenario "An Azure deployment named apart from the model is what the resource is asked for"
func TestDecisions_Azure_ExplicitDeploymentIsSent(t *testing.T) {
	resource := newDecisionsVendor(t, http.StatusOK, azureDecisionsAnswer)
	gw := newDecisionsGateway(t, decisionsSetup{
		vendor: newDecisionsVendor(t, http.StatusOK, decisionsAnswer),
		creds:  []domain.Credential{azureCred(resource.server.URL, map[string]string{"gpt-6-luna": "luna-eu-datazone"})},
	})

	rec := gw.post(t, strings.Replace(decisionsRequest, "openai/gpt-6-luna", "azure/gpt-6-luna", 1))

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	_, _, body, hits := resource.snapshot()
	require.Equal(t, 1, hits)
	assert.Equal(t, "luna-eu-datazone", gjson.Get(body, "model").String(),
		"Azure addresses a model by deployment, so the mapped deployment goes in the model field")
	confirms, _ := gw.spend.settled(t)
	require.Len(t, confirms, 1)
	assert.Equal(t, "gpt-6-luna", confirms[0].Model, "spend is recorded under the model, not the deployment")
}

// @scenario "An Azure endpoint copied with a trailing slash still reaches the route, and a proxy keeps its own path"
//
// The local server is not an Azure resource host, so its /openai prefix is a
// proxy's and stays; TestAzureResourceEndpoint covers trimming on Azure hosts.
func TestDecisions_Azure_EndpointSuffixesAreTolerated(t *testing.T) {
	cases := map[string]struct{ suffix, want string }{
		"slash":              {suffix: "/", want: "/openai/v1/decisions"},
		"proxy openai route": {suffix: "/openai", want: "/openai/openai/v1/decisions"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			resource := newDecisionsVendor(t, http.StatusOK, azureDecisionsAnswer)
			gw := newDecisionsGateway(t, decisionsSetup{
				vendor: newDecisionsVendor(t, http.StatusOK, decisionsAnswer),
				creds:  []domain.Credential{azureCred(resource.server.URL+tc.suffix, nil)},
			})

			rec := gw.post(t, strings.Replace(decisionsRequest, "openai/gpt-6-luna", "azure/gpt-6-luna", 1))

			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			path, _, _, hits := resource.snapshot()
			require.Equal(t, 1, hits)
			assert.Equal(t, tc.want, path)
		})
	}
}

// @scenario "An Azure error on a decisions call keeps its status"
func TestDecisions_Azure_ErrorKeepsItsStatus(t *testing.T) {
	const notFound = `{"error":{"code":"DeploymentNotFound","message":"The API deployment for this resource does not exist."}}`
	resource := newDecisionsVendor(t, http.StatusNotFound, notFound)
	gw := newDecisionsGateway(t, decisionsSetup{
		vendor: newDecisionsVendor(t, http.StatusOK, decisionsAnswer),
		creds:  []domain.Credential{azureCred(resource.server.URL, nil)},
	})

	rec := gw.post(t, strings.Replace(decisionsRequest, "openai/gpt-6-luna", "azure/gpt-6-luna", 1))

	assert.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	assert.Equal(t, "DeploymentNotFound", gjson.Get(rec.Body.String(), "error.code").String(), rec.Body.String())
}

// @scenario "A provider prefix pins a decisions call when the key holds both OpenAI and Azure"
func TestDecisions_ProviderPrefixPinsTheVendor(t *testing.T) {
	cases := map[string]struct {
		model       string
		wantAzure   bool
		wantPathFor string
	}{
		"openai prefix": {model: "openai/gpt-6-luna", wantPathFor: "/v1/decisions"},
		"azure prefix":  {model: "azure/gpt-6-luna", wantAzure: true, wantPathFor: "/openai/v1/decisions"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			resource := newDecisionsVendor(t, http.StatusOK, azureDecisionsAnswer)
			stock := newDecisionsVendor(t, http.StatusOK, decisionsAnswer)
			gw := newDecisionsGateway(t, decisionsSetup{
				vendor: stock,
				creds:  []domain.Credential{openAICred(nil), azureCred(resource.server.URL, nil)},
			})

			rec := gw.post(t, strings.Replace(decisionsRequest, "openai/gpt-6-luna", tc.model, 1))

			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			hit, idle := stock, resource
			if tc.wantAzure {
				hit, idle = resource, stock
			}
			path, _, _, hits := hit.snapshot()
			assert.Equal(t, 1, hits)
			assert.Equal(t, tc.wantPathFor, path)
			_, _, _, idleHits := idle.snapshot()
			assert.Equal(t, 0, idleHits, "the other vendor never receives the call")
		})
	}
}
