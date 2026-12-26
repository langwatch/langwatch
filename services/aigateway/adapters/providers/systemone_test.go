package providers

import (
	"testing"

	"github.com/stretchr/testify/assert"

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
}
