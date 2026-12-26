package providers

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// @scenario "Any host of an Azure resource reaches the one that serves Microsoft's models"
func TestAzureSystemOneEndpoint(t *testing.T) {
	const want = "https://acme-eu.services.ai.azure.com/providers/microsoft/v1/systemone"
	for _, endpoint := range []string{
		"https://acme-eu.services.ai.azure.com",
		"https://acme-eu.services.ai.azure.com/",
		"https://acme-eu.services.ai.azure.com/providers/microsoft/v1/systemone",
		"https://acme-eu.services.ai.azure.com/api/projects/evals",
		"https://acme-eu.openai.azure.com/openai/v1/",
		"https://acme-eu.cognitiveservices.azure.com/",
	} {
		cred := domain.Credential{ProviderID: domain.ProviderAzure, Extra: map[string]string{"endpoint": endpoint}}
		assert.Equal(t, want, azureSystemOneEndpoint(cred), endpoint)
	}

	proxy := domain.Credential{ProviderID: domain.ProviderAzure, Extra: map[string]string{"api_base": "https://apim.example.net/team-a/"}}
	assert.Equal(t, "https://apim.example.net/team-a/providers/microsoft/v1/systemone", azureSystemOneEndpoint(proxy),
		"a proxy keeps its own host and path")

	withQuery := domain.Credential{ProviderID: domain.ProviderAzure, Extra: map[string]string{"endpoint": "https://apim.example.net/team-a?tenant=example"}}
	assert.Equal(t, "https://apim.example.net/team-a/providers/microsoft/v1/systemone?tenant=example", azureSystemOneEndpoint(withQuery),
		"the route goes on the path, not in the query")
}

// @scenario "A System One call never reaches an Azure hostname bound to a private endpoint"
func TestAzureSystemOneRefusesBoundResourceHost(t *testing.T) {
	binding := acmeBinding()
	binding.Hostname = "acme-eu.services.ai.azure.com"
	router := &BifrostRouter{systemOneClient: &http.Client{Transport: refusingTransport{t: t}}}

	_, err := router.dispatchAzureSystemOne(t.Context(), systemOneCall{
		req:   &domain.Request{Type: domain.RequestTypeSystemOne, Body: []byte(`{"model":"azure/decision-1.1"}`)},
		model: "decision-1.1",
		cred: domain.Credential{
			ProviderID:       domain.ProviderAzure,
			APIKey:           "k",
			Extra:            map[string]string{"endpoint": "https://acme-eu.openai.azure.com"},
			PrivateEndpoints: domain.NewPrivateEndpointSet([]domain.PrivateEndpoint{binding}),
		},
	})

	assertNoRegisteredAddress(t, err)
	assert.True(t, herr.IsCode(err, domain.ErrBadRequest), err.Error())
	assert.Contains(t, err.Error(), "acme-eu.services.ai.azure.com")
}

// refusingTransport fails the test if a call is sent.
type refusingTransport struct{ t *testing.T }

func (r refusingTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	r.t.Errorf("unexpected call to %s", req.URL.Host)
	return nil, http.ErrUseLastResponse
}
