package providers

import (
	"context"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// dispatchNativeResponses serves /v1/responses on a provider that has the
// route itself. An own Azure address may only serve chat completions, so there
// the call can also go as one.
func (r *BifrostRouter) dispatchNativeResponses(ctx context.Context, call translatedResponses) (*domain.Response, error) {
	return azureResponses(r, call, func(native bool) (*domain.Response, error) {
		if native {
			return r.dispatchResponses(ctx, call.req, r.responsesProvider(call.cred, call.provider), call.model, call.cred)
		}
		return r.dispatchResponsesTranslated(ctx, call)
	})
}

// dispatchNativeResponsesStream is the streaming sibling. A stream that did
// not open has sent the caller nothing.
func (r *BifrostRouter) dispatchNativeResponsesStream(ctx context.Context, call translatedResponses) (domain.StreamIterator, error) {
	return azureResponses(r, call, func(native bool) (domain.StreamIterator, error) {
		if native {
			return r.dispatchResponsesStream(ctx, call.req, r.responsesProvider(call.cred, call.provider), call.model, call.cred)
		}
		return r.dispatchResponsesTranslatedStream(ctx, call)
	})
}

// azureResponses runs send natively, or on an own Azure address on the routes
// it may serve.
func azureResponses[T any](r *BifrostRouter, call translatedResponses, send func(native bool) (T, error)) (T, error) {
	target, own := azureOwnTargetFor(call.cred, call.model, azureResponsesOp)
	if !own {
		return send(true)
	}
	order := azureRouteOrder{
		memory: r.azureRoutes, key: azureRouteKey(call.cred, target, azureResponsesOp), routes: target.routes(azureResponsesOp), resource: target.resource,
	}
	attempt := func(route azureRoute) (T, error) { return send(route == azureOnV1) }
	return tryAzureRoutes(order, attempt, func(out T, err error) int {
		resp, _ := any(out).(*domain.Response)
		return azureAnswerStatus(resp, err)
	})
}
