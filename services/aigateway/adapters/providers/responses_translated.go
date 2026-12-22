package providers

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/bytedance/sonic"
	bfopenai "github.com/maximhq/bifrost/core/providers/openai"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// responsesNeedTranslation reports whether a /v1/responses request must be
// parsed and converted instead of raw-forwarded. Mistral serves chat
// completions only: with the raw body, bifrost posts the Responses body to
// /v1/chat/completions, which refuses it for having no "messages".
func responsesNeedTranslation(cred domain.Credential) bool {
	return cred.ProviderID == domain.ProviderMistral
}

// translatedResponses is one /v1/responses call on the translated lane.
type translatedResponses struct {
	req      *domain.Request
	provider bfschemas.ModelProvider
	model    string
	cred     domain.Credential
}

// buildResponsesRequest parses an OpenAI Responses body into bifrost's neutral
// Responses request, which the provider converts to its own wire. The virtual
// key decided the provider and model, so both overwrite the body's own, and the
// body's fallbacks are dropped because the gateway runs its own chain.
func buildResponsesRequest(bfCtx *bfschemas.BifrostContext, call translatedResponses) (*bfschemas.BifrostResponsesRequest, error) {
	if len(call.req.Body) == 0 {
		return nil, fmt.Errorf("empty responses request body")
	}
	var oaReq bfopenai.OpenAIResponsesRequest
	if err := sonic.Unmarshal(call.req.Body, &oaReq); err != nil {
		return nil, fmt.Errorf("parse responses body: %w", err)
	}
	bfReq := oaReq.ToBifrostResponsesRequest(bfCtx)
	if bfReq == nil {
		return nil, fmt.Errorf("responses body could not be converted")
	}
	bfReq.Provider = call.provider
	bfReq.Model = call.model
	bfReq.Fallbacks = nil
	developerAsSystem(bfReq)
	keepOnlyForcedTool(bfReq)
	return bfReq, nil
}

// keepOnlyForcedTool narrows the tools to the one a named tool_choice forces.
// Mistral takes no named choice: bifrost sends "any" in its place, which with
// several tools lets the model call one the caller did not force.
func keepOnlyForcedTool(bfReq *bfschemas.BifrostResponsesRequest) {
	if bfReq.Params == nil || bfReq.Params.ToolChoice == nil {
		return
	}
	choice := bfReq.Params.ToolChoice.ResponsesToolChoiceStruct
	if choice == nil || choice.Type != bfschemas.ResponsesToolChoiceTypeFunction || choice.Name == nil {
		return
	}
	var forced []bfschemas.ResponsesTool
	for i := range bfReq.Params.Tools {
		tool := &bfReq.Params.Tools[i]
		if tool.Type == bfschemas.ResponsesToolTypeFunction && tool.Name != nil && *tool.Name == *choice.Name {
			forced = append(forced, *tool)
		}
	}
	if len(forced) > 0 {
		bfReq.Params.Tools = forced
	}
}

// developerAsSystem renames the Responses "developer" role to "system": a chat
// endpoint such as Mistral's knows system, user, assistant and tool only.
func developerAsSystem(bfReq *bfschemas.BifrostResponsesRequest) {
	for i := range bfReq.Input {
		role := bfReq.Input[i].Role
		if role != nil && *role == bfschemas.ResponsesInputMessageRoleDeveloper {
			bfReq.Input[i].Role = bfschemas.Ptr(bfschemas.ResponsesInputMessageRoleSystem)
		}
	}
}

// prepareTranslated builds the bifrost context and request for a call, with
// the provider pinned to the credential.
func (r *BifrostRouter) prepareTranslated(ctx context.Context, call translatedResponses) (*bfschemas.BifrostContext, *bfschemas.BifrostResponsesRequest, error) {
	bfCtx := bfschemas.NewBifrostContext(withCredential(ctx, call.cred), time.Time{})
	bfReq, err := buildResponsesRequest(bfCtx, call)
	if err != nil {
		return nil, nil, herr.New(ctx, domain.ErrBadRequest, herr.M{"reason": err.Error()})
	}
	bfReq.Provider = r.pinnedProvider(call.cred, bfReq.Provider)
	return bfCtx, bfReq, nil
}

// dispatchResponsesTranslated serves a non-streaming /v1/responses request for
// a provider without a Responses route: bifrost converts it to the provider's
// chat call and the answer back to a Responses object.
func (r *BifrostRouter) dispatchResponsesTranslated(ctx context.Context, call translatedResponses) (*domain.Response, error) {
	bfCtx, bfReq, err := r.prepareTranslated(ctx, call)
	if err != nil {
		return nil, err
	}
	resp, berr := r.bf.ResponsesRequest(bfCtx, bfReq)
	if berr != nil {
		if answer, ok := r.responseFromBifrostError(berr, bfCtx, call.req.Type); ok {
			return answer, nil
		}
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}
	return &domain.Response{
		Body:       publicWireBody(resp),
		StatusCode: http.StatusOK,
		Usage:      extractResponsesUsage(resp),
	}, nil
}

// dispatchResponsesTranslatedStream is the streaming sibling: the provider's
// chat stream comes back as Responses events.
func (r *BifrostRouter) dispatchResponsesTranslatedStream(ctx context.Context, call translatedResponses) (domain.StreamIterator, error) {
	bfCtx, bfReq, err := r.prepareTranslated(ctx, call)
	if err != nil {
		return nil, err
	}
	ch, berr := r.bf.ResponsesStreamRequest(bfCtx, bfReq)
	if berr != nil {
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(bfCtx))
	}
	return &bifrostStreamIterator{ch: ch}, nil
}
