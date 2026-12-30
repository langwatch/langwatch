package providers

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Azure addresses that are not a bare resource: an API Management gateway, a
// proxy, or an address that names a deployment. Bifrost's Azure provider only calls
// /openai/v1, which many of them do not serve, so these calls go through an
// OpenAI-wire provider derived from the address, with the path, the version
// and the key header set per call.
// Spec: specs/ai-gateway/azure-own-addresses.feature

// azureOwnPrefix namespaces the provider keys derived for these addresses.
const azureOwnPrefix = "azure-url-"

// azureDefaultAPIVersion is sent when a credential names no version.
const azureDefaultAPIVersion = "2025-04-01-preview"

const (
	azureChatOp       = "/chat/completions"
	azureEmbeddingsOp = "/embeddings"
	azureResponsesOp  = "/responses"
)

const (
	azureDeploymentsPath = "/openai/deployments"
	azureVersionParam    = "api-version"
)

// azureOwnTarget is where one call to such an address goes.
type azureOwnTarget struct {
	base   string
	path   string
	bearer bool
	// wire is the deployment name, the model field of the body.
	wire string
	// orV1 allows the resource's /openai/v1 route as well.
	orV1 bool
	// v1First is set for a resource: its v1 route finds the deployment by name,
	// so the one in the saved address only answers when there is none.
	v1First bool
}

// azureOwnTargetFor is the target for a model and operation. False for a plain
// resource, an address of a v1 API, a Claude model (Azure serves those on
// their own route) and any other provider: those calls stay as they are.
func azureOwnTargetFor(cred domain.Credential, model, op string) (azureOwnTarget, bool) {
	if cred.ProviderID != domain.ProviderAzure || isClaudeOnAzure(cred, model) {
		return azureOwnTarget{}, false
	}
	base, query := azureAddress(credExtra(cred, "endpoint", "api_base"))
	address, _, named := azureNamedDeployment(base)
	if named {
		base = address
	}
	resource := isAzureResourceHost(base)
	servesV1 := resource || strings.HasSuffix(base, "/openai/v1")
	if base == "" || (servesV1 && !named) {
		return azureOwnTarget{}, false
	}

	target := azureOwnTarget{base: base, wire: cmp.Or(cred.DeploymentMap[model], model), v1First: resource}
	target.bearer = !resource && strings.EqualFold(strings.TrimSpace(cred.Extra["use_azure_gateway"]), "true")
	target.orV1 = resource || (!target.bearer && !named)
	route, versioned := target.route(op, named)
	target.path = route + azureOwnQuery(cred, query, versioned)
	return target, true
}

// route is the path behind the address, and whether it takes an api-version. A
// v1 API takes none. named says the address holds its deployment already.
func (t azureOwnTarget) route(op string, named bool) (path string, versioned bool) {
	scoped := "/deployments/" + url.PathEscape(t.wire) + op
	switch {
	case named:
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

// provider registers the address and returns its derived provider key. It
// holds no key: that goes with each call.
func (t azureOwnTarget) provider(reg *anthropicCompatRegistry) bfschemas.ModelProvider {
	sum := sha256.Sum256([]byte(t.base))
	return reg.registerEndpoint(anthropicCompatEndpoint{
		baseURL: t.base, keyless: true, baseType: bfschemas.OpenAI, chatOnly: true,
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
	// v1First tries /openai/v1 before the deployment address.
	v1First bool
}

// sendAzure runs send where the credential's address serves it. When the
// address could also be a v1 API, a 404 is tried once on the other route, and
// the one that answered is kept. send must report a 404 before any answer byte
// reached the caller, which both the whole and the streamed calls do.
func sendAzure[T any](r *BifrostRouter, c azureDispatch, send func() (T, *bfschemas.BifrostError)) (T, *bfschemas.BifrostError) {
	model, provider := *c.model, *c.provider
	target, own := azureOwnTargetFor(c.cred, model, c.op)
	if !own || r.anthropicCompat == nil {
		return send()
	}
	attempt := func(onV1 bool) (T, *bfschemas.BifrostError) {
		if onV1 {
			*c.provider, *c.model = provider, model
			c.ctx.ClearValue(bfschemas.BifrostContextKeyURLPath)
			c.ctx.SetValue(bfschemas.BifrostContextKeyExtraHeaders, azureV1Headers(c.cred))
			return send()
		}
		*c.provider, *c.model = target.provider(r.anthropicCompat), target.wire
		c.ctx.SetValue(bfschemas.BifrostContextKeyURLPath, target.path)
		c.ctx.SetValue(bfschemas.BifrostContextKeyExtraHeaders, map[string][]string(target.headers(c.cred)))
		out, berr := send()
		if berr != nil {
			berr.ExtraFields.RoutingInfo.Provider = provider
		}
		return out, berr
	}
	if !target.orV1 {
		return attempt(false)
	}
	order := azureRouteOrder{key: azureRouteKey(c.cred, target, c.op), v1First: c.v1First || target.v1First}
	return tryAzureRoutes(r.azureRoutes, order, attempt)
}

// azureRouteOrder is which route a call tries first, and the key the one that
// answers is kept under.
type azureRouteOrder struct {
	key     string
	v1First bool
}

// tryAzureRoutes calls attempt on the route kept for the call, or on both in turn
// until one does not answer 404. When both do, the first 404 is returned.
func tryAzureRoutes[T any](routes *azureRouteMemory, order azureRouteOrder, attempt func(onV1 bool) (T, *bfschemas.BifrostError)) (T, *bfschemas.BifrostError) {
	if onV1, kept := routes.get(order.key); kept {
		out, berr := attempt(onV1)
		if bfNotFound(berr) {
			routes.forget(order.key)
		}
		return out, berr
	}
	first, firstErr := attempt(order.v1First)
	if firstErr == nil {
		routes.keep(order.key, order.v1First)
	}
	if !bfNotFound(firstErr) {
		return first, firstErr
	}
	other, otherErr := attempt(!order.v1First)
	if otherErr == nil {
		routes.keep(order.key, !order.v1First)
	}
	if bfNotFound(otherErr) {
		return first, firstErr
	}
	return other, otherErr
}

func bfNotFound(berr *bfschemas.BifrostError) bool {
	return berr != nil && bfStatus(berr) == http.StatusNotFound
}

// streamChat opens a chat stream.
func (r *BifrostRouter) streamChat(ctx *bfschemas.BifrostContext, req *bfschemas.BifrostChatRequest, cred domain.Credential) (chan *bfschemas.BifrostStreamChunk, *bfschemas.BifrostError) {
	call := azureDispatch{ctx: ctx, cred: cred, op: azureChatOp, provider: &req.Provider, model: &req.Model}
	return sendAzure(r, call, func() (chan *bfschemas.BifrostStreamChunk, *bfschemas.BifrostError) {
		return r.bf.ChatCompletionStreamRequest(ctx, req)
	})
}

// azureMessagesCall is a translated /v1/messages call: Responses on a v1 API,
// a chat completion on a deployment address.
func azureMessagesCall(ctx *bfschemas.BifrostContext, req *bfschemas.BifrostResponsesRequest, cred domain.Credential) azureDispatch {
	return azureDispatch{ctx: ctx, cred: cred, op: azureChatOp, provider: &req.Provider, model: &req.Model, v1First: true}
}

// dispatchNativeResponses serves /v1/responses on a provider that has the
// route itself. An own Azure address may only serve chat completions: with the
// gateway switch on the call goes there at once, otherwise after a 404 on v1.
func (r *BifrostRouter) dispatchNativeResponses(ctx context.Context, call translatedResponses) (*domain.Response, error) {
	inChat, orChat, keep := r.azureResponsesRoute(call)
	if inChat {
		return r.dispatchResponsesTranslated(ctx, call)
	}
	resp, err := r.dispatchResponses(ctx, call.req, r.responsesProvider(call.cred, call.provider), call.model, call.cred)
	if !orChat || !answeredNotFound(resp, err) {
		return resp, err
	}
	chat, chatErr := r.dispatchResponsesTranslated(ctx, call)
	if answeredNotFound(chat, chatErr) {
		return resp, err
	}
	if chatErr == nil && chat.StatusCode < http.StatusBadRequest {
		keep()
	}
	return chat, chatErr
}

// dispatchNativeResponsesStream is the streaming sibling. A stream that did
// not open has sent the caller nothing.
func (r *BifrostRouter) dispatchNativeResponsesStream(ctx context.Context, call translatedResponses) (domain.StreamIterator, error) {
	inChat, orChat, keep := r.azureResponsesRoute(call)
	if inChat {
		return r.dispatchResponsesTranslatedStream(ctx, call)
	}
	stream, err := r.dispatchResponsesStream(ctx, call.req, r.responsesProvider(call.cred, call.provider), call.model, call.cred)
	if !orChat || !answeredNotFound(nil, err) {
		return stream, err
	}
	chat, chatErr := r.dispatchResponsesTranslatedStream(ctx, call)
	if answeredNotFound(nil, chatErr) {
		return nil, err
	}
	if chatErr == nil {
		keep()
	}
	return chat, chatErr
}

// azureResponsesRoute says whether a call to an own Azure address goes as a
// chat completion at once, or may after a 404 on v1.
func (r *BifrostRouter) azureResponsesRoute(call translatedResponses) (inChat, orChat bool, keep func()) {
	target, own := azureOwnTargetFor(call.cred, call.model, azureChatOp)
	if !own {
		return false, false, nil
	}
	key := azureRouteKey(call.cred, target, azureResponsesOp)
	_, kept := r.azureRoutes.get(key)
	return target.bearer || kept, true, func() { r.azureRoutes.keep(key, false) }
}

func answeredNotFound(resp *domain.Response, err error) bool {
	var upstream *domain.UpstreamError
	if errors.As(err, &upstream) {
		return upstream.StatusCode == http.StatusNotFound
	}
	return err == nil && resp != nil && resp.StatusCode == http.StatusNotFound
}

// How long a route is kept, and for how many credentials.
const (
	azureRouteTTL = time.Hour
	azureRouteMax = 4096
)

// azureRouteMemory keeps which route last answered. In memory only: a process
// that starts over asks once more.
type azureRouteMemory struct {
	routes *lru.Cache[string, azureKeptRoute]
	now    func() time.Time
}

type azureKeptRoute struct {
	onV1  bool
	until time.Time
}

func newAzureRouteMemory() *azureRouteMemory {
	routes, _ := lru.New[string, azureKeptRoute](azureRouteMax) // fails only for a size below one
	return &azureRouteMemory{routes: routes, now: time.Now}
}

// azureRouteKey names a deployment on a credential by the address and a hash of
// the key: every inline credential shares one id.
func azureRouteKey(cred domain.Credential, target azureOwnTarget, op string) string {
	sum := sha256.Sum256([]byte(target.base + "\x00" + target.wire + "\x00" + op + "\x00" + cred.APIKey))
	return hex.EncodeToString(sum[:])
}

func (m *azureRouteMemory) get(key string) (onV1, kept bool) {
	if m == nil {
		return false, false
	}
	route, ok := m.routes.Get(key)
	if !ok || m.now().After(route.until) {
		return false, false
	}
	return route.onV1, true
}

func (m *azureRouteMemory) keep(key string, onV1 bool) {
	if m != nil {
		m.routes.Add(key, azureKeptRoute{onV1: onV1, until: m.now().Add(azureRouteTTL)})
	}
}

func (m *azureRouteMemory) forget(key string) {
	if m != nil {
		m.routes.Remove(key)
	}
}
