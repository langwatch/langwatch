package providers

import "strings"

// azureResourceEndpoint is the resource root Bifrost's Azure provider joins
// every route to (/openai/v1/..., /anthropic/v1/...). The Azure portal shows
// the v1 base URL (https://<resource>.openai.azure.com/openai/v1/), so a copied
// endpoint may end in /openai/v1 or /openai, or a slash; each would double the path.
func azureResourceEndpoint(raw string) string {
	endpoint := strings.TrimRight(strings.TrimSpace(raw), "/")
	endpoint = strings.TrimSuffix(endpoint, "/openai/v1")
	endpoint = strings.TrimSuffix(endpoint, "/openai")
	return strings.TrimRight(endpoint, "/")
}
