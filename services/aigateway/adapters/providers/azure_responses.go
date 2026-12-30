package providers

import (
	"context"
	"errors"
	"net/http"

	"github.com/langwatch/langwatch/pkg/herr"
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

// azureAnswerStatus is the HTTP status of a finished attempt. A request the
// chat conversion refuses counts as a 400: the Responses route may take it.
func azureAnswerStatus(resp *domain.Response, err error) int {
	var upstream *domain.UpstreamError
	switch {
	case errors.As(err, &upstream):
		return upstream.StatusCode
	case err != nil && (herr.IsCode(err, domain.ErrUnsupportedParameter) || herr.IsCode(err, domain.ErrBadRequest)):
		return http.StatusBadRequest
	case err != nil:
		return azureNoStatus
	case resp != nil && resp.StatusCode >= http.StatusMultipleChoices:
		return resp.StatusCode
	default:
		return azureAnswered
	}
}
