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

// azureDispatch is one Bifrost call on an Azure credential. provider and model
// point into the request, so an attempt can name its own.
type azureDispatch struct {
	ctx      *bfschemas.BifrostContext
	cred     domain.Credential
	op       string
	provider *bfschemas.ModelProvider
	model    *string
	// params points to a chat completion's parameters, nil for other calls.
	params **bfschemas.ChatParameters
}

// sendAzure runs send where the credential's address serves it (see
// azureOwnTarget.routes). send must report an error before any answer byte
// reached the caller, which both the whole and the streamed calls do.
func sendAzure[T any](r *BifrostRouter, c azureDispatch, send func() (T, *bfschemas.BifrostError)) (T, *bfschemas.BifrostError) {
	target, own := azureOwnTargetFor(c.cred, *c.model, c.op)
	if !own || r.azureEndpoints == nil {
		return send()
	}
	model, provider := *c.model, *c.provider
	var params *bfschemas.ChatParameters
	if c.params != nil {
		params = *c.params
	}
	onOwn := func(base, path string, headers http.Header) (T, *bfschemas.BifrostError) {
		*c.provider, *c.model = r.azureProvider(base), target.wire
		c.ctx.SetValue(bfschemas.BifrostContextKeyURLPath, path)
		c.ctx.SetValue(bfschemas.BifrostContextKeyExtraHeaders, map[string][]string(headers))
		if kept := azureKeptParams(params); kept != nil {
			*c.params = kept
			c.ctx.SetValue(bfschemas.BifrostContextKeyPassthroughExtraParams, true)
		}
		out, berr := send()
		if azureEndpointGone(berr) {
			*c.provider = r.azureProvider(base)
			out, berr = send()
		}
		if berr != nil {
			berr.ExtraFields.RoutingInfo.Provider = provider
		}
		return out, berr
	}
	attempt := func(route azureRoute) (T, *bfschemas.BifrostError) {
		switch route {
		case azureOnDeployment:
			return onOwn(target.base, target.path, target.headers(c.cred))
		case azureOnV1Chat:
			keyed := target
			keyed.bearer = false
			return onOwn(target.v1, "/openai/v1"+azureChatOp, keyed.headers(c.cred))
		default:
			*c.provider, *c.model = provider, model
			if c.params != nil {
				*c.params = params
				c.ctx.ClearValue(bfschemas.BifrostContextKeyPassthroughExtraParams)
			}
			c.ctx.ClearValue(bfschemas.BifrostContextKeyURLPath)
			c.ctx.SetValue(bfschemas.BifrostContextKeyExtraHeaders, azureV1Headers(c.cred))
			return send()
		}
	}
	order := azureRouteOrder{memory: r.azureRoutes, key: azureRouteKey(c.cred, target, c.op), routes: target.routes(c.op), resource: target.resource}
	return tryAzureRoutes(order, attempt, func(_ T, berr *bfschemas.BifrostError) int { return azureStatus(berr) })
}

// azureKeptParams moves the parameters Bifrost strips for a provider that is not
// OpenAI or Azure by name to the ones it passes on as they are. Nil when the
// call has none of them.
func azureKeptParams(params *bfschemas.ChatParameters) *bfschemas.ChatParameters {
	if params == nil {
		return nil
	}
	extra := map[string]any{}
	if params.PromptCacheKey != nil {
		extra["prompt_cache_key"] = *params.PromptCacheKey
	}
	if params.PromptCacheRetention != nil {
		extra["prompt_cache_retention"] = *params.PromptCacheRetention
	}
	if params.Verbosity != nil {
		extra["verbosity"] = *params.Verbosity
	}
	if params.Store != nil {
		extra["store"] = *params.Store
	}
	if params.Prediction != nil {
		extra["prediction"] = params.Prediction
	}
	if len(extra) == 0 {
		return nil
	}
	kept := *params
	kept.ExtraParams = extra
	return &kept
}

// azureEndpointGone reports a call that never left: the endpoint's provider was
// evicted between its registration and the call.
func azureEndpointGone(berr *bfschemas.BifrostError) bool {
	if berr == nil || berr.Error == nil {
		return false
	}
	return strings.Contains(berr.Error.Message, noEndpointRegistered) || strings.Contains(berr.Error.Message, "provider is shutting down")
}

// streamChat opens a chat stream.
func (r *BifrostRouter) streamChat(ctx *bfschemas.BifrostContext, req *bfschemas.BifrostChatRequest, cred domain.Credential) (chan *bfschemas.BifrostStreamChunk, *bfschemas.BifrostError) {
	return sendAzure(r, azureChatCall(ctx, req, cred), func() (chan *bfschemas.BifrostStreamChunk, *bfschemas.BifrostError) {
		return r.bf.ChatCompletionStreamRequest(ctx, req)
	})
}

func azureChatCall(ctx *bfschemas.BifrostContext, req *bfschemas.BifrostChatRequest, cred domain.Credential) azureDispatch {
	return azureDispatch{ctx: ctx, cred: cred, op: azureChatOp, provider: &req.Provider, model: &req.Model, params: &req.Params}
}

func azureMessagesCall(ctx *bfschemas.BifrostContext, req *bfschemas.BifrostResponsesRequest, cred domain.Credential) azureDispatch {
	return azureDispatch{ctx: ctx, cred: cred, op: azureMessagesOp, provider: &req.Provider, model: &req.Model}
}
