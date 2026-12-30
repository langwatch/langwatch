package providers

import (
	"net/http"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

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

// azureAsked is what a call named before an attempt changed it.
type azureAsked struct {
	provider bfschemas.ModelProvider
	model    string
	params   *bfschemas.ChatParameters
}

func (c azureDispatch) asked() azureAsked {
	asked := azureAsked{provider: *c.provider, model: *c.model}
	if c.params != nil {
		asked.params = *c.params
	}
	return asked
}

// pointAt sends the next attempt to a path behind an own address.
func (c azureDispatch) pointAt(asked azureAsked, path string, headers http.Header) {
	c.ctx.SetValue(bfschemas.BifrostContextKeyURLPath, path)
	c.ctx.SetValue(bfschemas.BifrostContextKeyExtraHeaders, map[string][]string(headers))
	if kept := azureKeptParams(asked.params); kept != nil {
		*c.params = kept
		c.ctx.SetValue(bfschemas.BifrostContextKeyPassthroughExtraParams, true)
	}
}

// restore sends the next attempt as it was asked, through Bifrost's Azure provider.
func (c azureDispatch) restore(asked azureAsked) {
	*c.provider, *c.model = asked.provider, asked.model
	if c.params != nil {
		*c.params = asked.params
		c.ctx.ClearValue(bfschemas.BifrostContextKeyPassthroughExtraParams)
	}
	c.ctx.ClearValue(bfschemas.BifrostContextKeyURLPath)
	c.ctx.SetValue(bfschemas.BifrostContextKeyExtraHeaders, azureV1Headers(c.cred))
}

// sendAzure runs send where the credential's address serves it (see
// azureOwnTarget.routes). send must report an error before any answer byte
// reached the caller, which both the whole and the streamed calls do.
func sendAzure[T any](r *BifrostRouter, c azureDispatch, send func() (T, *bfschemas.BifrostError)) (T, *bfschemas.BifrostError) {
	target, own := azureOwnTargetFor(c.cred, *c.model, c.op)
	if !own || r.azureEndpoints == nil {
		return send()
	}
	asked := c.asked()
	onOwn := func(base, path string, headers http.Header) (T, *bfschemas.BifrostError) {
		*c.provider, *c.model = r.azureProvider(base), target.wire
		c.pointAt(asked, path, headers)
		out, berr := send()
		if azureEndpointGone(berr) {
			*c.provider = r.azureProvider(base)
			out, berr = send()
		}
		if berr != nil {
			berr.ExtraFields.RoutingInfo.Provider = asked.provider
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
			c.restore(asked)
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
