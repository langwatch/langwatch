package providers

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/url"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Azure addresses that are not a bare resource: an API Management gateway, a
// proxy, or an address that names a deployment. Bifrost's Azure provider only calls
// /openai/v1, which many of them do not serve, so these calls go through an
// OpenAI-wire provider derived from the address (specs/ai-gateway/azure-own-addresses.feature).

// azureOwnPrefix namespaces the provider keys derived for these addresses.
const azureOwnPrefix = "azure-url-"

// azureMaxEndpoints bounds the registry of these addresses, as
// anthropicCompatMaxEndpoints does for the other derived providers.
const azureMaxEndpoints = 64

// azureDefaultAPIVersion is sent when a credential names no version.
const azureDefaultAPIVersion = "2025-04-01-preview"

const (
	azureChatOp       = "/chat/completions"
	azureEmbeddingsOp = "/embeddings"
	azureResponsesOp  = "/responses"
	// azureMessagesOp is a translated /v1/messages call: Responses on v1, a
	// chat completion everywhere else.
	azureMessagesOp = "/messages"
)

const (
	azureDeploymentsPath = "/openai/deployments"
	azureVersionParam    = "api-version"
)

// azureOwnTarget is where the calls of a model to such an address go.
type azureOwnTarget struct {
	base   string
	path   string
	bearer bool
	// wire is the deployment name, the model field of the body.
	wire string
	// resource is set on Azure's own hosts, whose routes are known.
	resource bool
	// named is set when the address holds its deployment.
	named bool
	// v1 is the root of the address's /openai/v1 routes.
	v1 string
}

// azureOwnTargetFor is the target for a model and operation. False for a plain
// resource, an address of a v1 API, a Claude model (Azure serves those on
// their own route) and any other provider: those calls stay as they are.
func azureOwnTargetFor(cred domain.Credential, model, op string) (azureOwnTarget, bool) {
	if cred.ProviderID != domain.ProviderAzure || isClaudeOnAzure(cred, model) {
		return azureOwnTarget{}, false
	}
	saved := credExtra(cred, "endpoint", "api_base")
	base, query := azureAddress(saved)
	address, _, named := azureNamedDeployment(base)
	if named {
		base = address
	}
	resource := isAzureResourceHost(base)
	servesV1 := resource || strings.HasSuffix(base, "/openai/v1")
	if base == "" || (servesV1 && !named) {
		return azureOwnTarget{}, false
	}
	if op == azureMessagesOp {
		op = azureChatOp
	}

	target := azureOwnTarget{
		base: base, wire: cmp.Or(cred.DeploymentMap[model], model),
		resource: resource, named: named, v1: azureResourceEndpoint(saved),
	}
	target.bearer = !resource && strings.EqualFold(strings.TrimSpace(cred.Extra["use_azure_gateway"]), "true")
	route, versioned := target.route(op)
	target.path = route + azureOwnQuery(cred, query, versioned)
	return target, true
}

// route is the path behind the address, and whether it takes an api-version. A
// v1 API takes none.
func (t azureOwnTarget) route(op string) (path string, versioned bool) {
	scoped := "/deployments/" + url.PathEscape(t.wire) + op
	switch {
	case t.named:
		return op, true
	case t.bearer && strings.Contains(t.base+"/", "/openai/"):
		return scoped, true
	case t.bearer:
		return op, true
	case strings.HasSuffix(t.base, "/v1"):
		return op, false
	case strings.HasSuffix(t.base, "/openai"):
		return scoped, true
	default:
		return "/openai" + scoped, true
	}
}

// azureOwnQuery is the query of the saved address with the api-version: the
// address's own, the saved one or the default.
func azureOwnQuery(cred domain.Credential, query url.Values, versioned bool) string {
	switch {
	case !versioned:
		query.Del(azureVersionParam)
	case query.Get(azureVersionParam) == "":
		query.Set(azureVersionParam, cmp.Or(strings.TrimSpace(cred.Extra["api_version"]), azureDefaultAPIVersion))
	}
	if len(query) == 0 {
		return ""
	}
	return "?" + query.Encode()
}

// headers are the key under the header this address takes, and the extra
// headers saved with it. A saved Authorization header replaces ours, and a
// saved api-key travels next to a bearer key, as an OpenAI client sends them.
func (t azureOwnTarget) headers(cred domain.Credential) http.Header {
	headers := domain.AzureExtraHeaders(cred)
	if headers == nil {
		headers = http.Header{}
	}
	switch {
	case !t.bearer:
		headers.Set("Api-Key", cred.APIKey)
	case headers.Get("Authorization") == "":
		headers.Set("Authorization", "Bearer "+cred.APIKey)
	}
	return headers
}

// azureProvider registers the root of an Azure address and returns its derived
// provider key. It holds no key: that goes with each call.
func (r *BifrostRouter) azureProvider(base string) bfschemas.ModelProvider {
	sum := sha256.Sum256([]byte(base))
	return r.azureEndpoints.registerEndpoint(anthropicCompatEndpoint{
		baseURL: base, keyless: true, baseType: bfschemas.OpenAI, chatOnly: true,
	}, bfschemas.ModelProvider(azureOwnPrefix+hex.EncodeToString(sum[:8])))
}

// azureV1Headers are the extra headers of a call Bifrost's Azure provider
// makes. It writes the key itself.
func azureV1Headers(cred domain.Credential) map[string][]string {
	headers := domain.AzureExtraHeaders(cred)
	headers.Del("Api-Key")
	if len(headers) == 0 {
		return nil
	}
	return headers
}

// withAzureExtraHeaders puts them on the context every Bifrost call starts from.
func withAzureExtraHeaders(ctx context.Context, cred domain.Credential) context.Context {
	if headers := azureV1Headers(cred); headers != nil {
		return context.WithValue(ctx, bfschemas.BifrostContextKeyExtraHeaders, headers)
	}
	return ctx
}
