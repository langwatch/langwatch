package providers

import (
	"net/url"
	"strings"
)

// azureResourceHostSuffixes are the hosts of Azure OpenAI resources. Only these
// get their /openai or /openai/v1 suffix trimmed: a proxy or APIM API may use
// /openai as its own prefix, and trimming it there would change the route.
var azureResourceHostSuffixes = []string{".openai.azure.com", ".cognitiveservices.azure.com", ".services.ai.azure.com"}

// azureResourceEndpoint is the resource root Bifrost's Azure provider joins
// every route to (/openai/v1/..., /anthropic/v1/...). The Azure portal shows
// the v1 base URL (https://<resource>.openai.azure.com/openai/v1/), so on a
// resource host a copied /openai/v1 or /openai suffix is dropped; elsewhere only a trailing slash.
func azureResourceEndpoint(raw string) string {
	endpoint := strings.TrimRight(strings.TrimSpace(raw), "/")
	if !isAzureResourceHost(endpoint) {
		return endpoint
	}
	endpoint = strings.TrimSuffix(endpoint, "/openai/v1")
	endpoint = strings.TrimSuffix(endpoint, "/openai")
	return strings.TrimRight(endpoint, "/")
}

func isAzureResourceHost(endpoint string) bool {
	u, err := url.Parse(endpoint)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	for _, suffix := range azureResourceHostSuffixes {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return false
}
