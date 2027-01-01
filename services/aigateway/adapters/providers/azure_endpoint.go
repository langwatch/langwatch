package providers

import (
	"net/url"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// azureResourceHostSuffixes are the hosts of Azure OpenAI resources.
var azureResourceHostSuffixes = []string{".openai.azure.com", ".cognitiveservices.azure.com", ".services.ai.azure.com"}

// azureOperationSuffixes end a full link, as the Azure portal's target URI.
var azureOperationSuffixes = []string{azureChatOp, azureEmbeddingsOp, azureResponsesOp}

// azureAddress splits a saved endpoint into its address, without trailing slash
// and operation, and the query it was saved with, never nil.
func azureAddress(raw string) (string, url.Values) {
	base, _, _ := strings.Cut(strings.TrimSpace(raw), "#")
	base, rawQuery, _ := strings.Cut(base, "?")
	query, _ := url.ParseQuery(rawQuery) // keeps the pairs it could read
	base = strings.TrimRight(base, "/")
	for _, op := range azureOperationSuffixes {
		// Behind /openai/deployments it is a deployment's name.
		if rest, ends := strings.CutSuffix(base, op); ends && !strings.HasSuffix(rest, azureDeploymentsPath) {
			base = rest
			break
		}
	}
	base = strings.TrimSuffix(strings.TrimRight(base, "/"), azureDeploymentsPath)
	return strings.TrimRight(base, "/"), query
}

// azureNamedDeployment is an address up to the deployment it names, and what
// comes before /openai/deployments. False when it names none.
func azureNamedDeployment(base string) (named, root string, ok bool) {
	root, rest, found := strings.Cut(base, azureDeploymentsPath+"/")
	name, _, _ := strings.Cut(rest, "/")
	if !found || name == "" {
		return "", "", false
	}
	return root + azureDeploymentsPath + "/" + name, root, true
}

// azureResourceEndpoint is the root Bifrost's Azure provider joins every route
// to (/openai/v1/..., /anthropic/v1/...). A resource serves them all at its
// host, so any path saved after it is dropped. Elsewhere only /openai/v1 and a
// named deployment are: another path may be a gateway's own prefix.
func azureResourceEndpoint(raw string) string {
	endpoint, _ := azureAddress(raw)
	if isAzureResourceHost(endpoint) {
		u, _ := url.Parse(endpoint) // parsed by isAzureResourceHost
		return u.Scheme + "://" + u.Host
	}
	if _, root, named := azureNamedDeployment(endpoint); named {
		return strings.TrimRight(root, "/")
	}
	return strings.TrimRight(strings.TrimSuffix(endpoint, "/openai/v1"), "/")
}

// isClaudeOnAzure reports a Claude deployment, which Azure serves on its
// Anthropic route.
func isClaudeOnAzure(cred domain.Credential, model string) bool {
	return bfschemas.IsAnthropicModel(model) || bfschemas.IsAnthropicModel(cred.DeploymentMap[model])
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
