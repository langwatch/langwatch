package providers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/bytedance/sonic"
	bfopenai "github.com/maximhq/bifrost/core/providers/openai"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// responsesNeedTranslation reports whether a /v1/responses request must be
// parsed and converted instead of raw-forwarded. OpenAI, Azure OpenAI and xAI
// serve this route themselves. To any other provider bifrost posts the raw body
// on that provider's own route, which refuses it for its unknown fields.
func responsesNeedTranslation(cred domain.Credential, model string) bool {
	switch cred.ProviderID {
	case domain.ProviderOpenAI, domain.ProviderXAI:
		return false
	case domain.ProviderAzure:
		return isClaudeOnAzure(cred, model)
	default:
		return true
	}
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
	body, err := withAcceptedCacheLifetimes(bfCtx, policyTarget{provider: call.provider, model: call.model}, call.req.Body)
	if err != nil {
		return nil, err
	}
	var oaReq bfopenai.OpenAIResponsesRequest
	if err := sonic.Unmarshal(body, &oaReq); err != nil {
		return nil, fmt.Errorf("parse responses body: %w", err)
	}
	var stored struct {
		Prompt json.RawMessage `json:"prompt"`
	}
	if err := sonic.Unmarshal(call.req.Body, &stored); err == nil && len(stored.Prompt) > 0 && string(stored.Prompt) != "null" {
		return nil, refusedFunctionally("prompt", translatedLabel(call), "this provider keeps no stored prompts, so the prompt would silently be missing")
	}
	bfReq := oaReq.ToBifrostResponsesRequest(bfCtx)
	if bfReq == nil {
		return nil, fmt.Errorf("responses body could not be converted")
	}
	if refusal := refusedOnTranslatedLane(bfReq, translatedLabel(call)); refusal != nil {
		return nil, refusal
	}
	bfReq.Provider = call.provider
	bfReq.Model = call.model
	bfReq.Fallbacks = nil
	instructionsAsSystem(bfReq)
	developerAsSystem(bfReq)
	if call.cred.ProviderID == domain.ProviderMistral {
		keepOnlyForcedTool(bfReq)
	}
	toolChoiceModeAsString(bfReq)
	return bfReq, nil
}

// translatedLabel names the target of a refusal the way callers name models.
func translatedLabel(call translatedResponses) string {
	return string(call.cred.ProviderID) + "/" + call.model
}

// refusedOnTranslatedLane refuses the Responses fields the conversion cannot
// carry, so the answer is never one the caller did not ask for.
func refusedOnTranslatedLane(bfReq *bfschemas.BifrostResponsesRequest, label string) *paramRefusalError {
	if holdsInputItem(bfReq.Input, bfschemas.ResponsesMessageTypeItemReference) {
		return refusedFunctionally("input", label, "this provider keeps no stored items, so an item_reference would silently be missing")
	}
	if holdsInputItem(bfReq.Input, bfschemas.ResponsesMessageTypeCompaction) {
		return refusedFunctionally("input", label, "only OpenAI can read a compaction item, so the earlier turns in it would silently be missing")
	}
	p := bfReq.Params
	if p == nil {
		return nil
	}
	switch {
	case p.PreviousResponseID != nil:
		return refusedFunctionally("previous_response_id", label, "this provider keeps no stored responses, so the earlier turns would silently be missing")
	case p.Conversation != nil:
		return refusedFunctionally("conversation", label, "this provider keeps no stored conversations, so the earlier turns would silently be missing")
	case p.Background != nil && *p.Background:
		return refusedFunctionally("background", label, "the background response id the caller expects to poll would be silently absent")
	case p.MaxToolCalls != nil:
		return refusedFunctionally("max_tool_calls", label, "the tool-call cap would be silently unenforced")
	case p.TopLogProbs != nil && *p.TopLogProbs > 0:
		return refusedFunctionally("top_logprobs", label, "the requested log probabilities would be silently absent from the response")
	case asksForLogProbs(p.Include):
		return refusedFunctionally("include", label, "the requested log probabilities would be silently absent from the response")
	case hasNonFunctionTool(p.Tools):
		return refusedFunctionally("tools", label, "the gateway converts function tools only for this provider, so the hosted tool would silently not run")
	}
	return refusedToolChoice(p, label)
}

// refusedToolChoice refuses an object tool_choice the chat lane would lose:
// bifrost drops a hosted or allowed_tools choice, and a named one matching no
// tool, so the call would run unforced.
func refusedToolChoice(p *bfschemas.ResponsesParameters, label string) *paramRefusalError {
	if p.ToolChoice == nil || p.ToolChoice.ResponsesToolChoiceStruct == nil {
		return nil
	}
	choice := p.ToolChoice.ResponsesToolChoiceStruct
	switch choice.Type {
	case bfschemas.ResponsesToolChoiceTypeNone, bfschemas.ResponsesToolChoiceTypeAuto,
		bfschemas.ResponsesToolChoiceTypeAny, bfschemas.ResponsesToolChoiceTypeRequired:
		return nil
	case bfschemas.ResponsesToolChoiceTypeFunction:
		if choice.Name == nil || !hasFunctionTool(p.Tools, *choice.Name) {
			return refusedFunctionally("tool_choice", label, "the forced function matches no tool in the request, so the model would answer unforced")
		}
		return nil
	default:
		return refusedFunctionally("tool_choice", label, fmt.Sprintf("this provider cannot force a %q tool choice, so the model would answer unforced", choice.Type))
	}
}

func holdsInputItem(input []bfschemas.ResponsesMessage, kind bfschemas.ResponsesMessageType) bool {
	for i := range input {
		if input[i].Type != nil && *input[i].Type == kind {
			return true
		}
	}
	return false
}

func hasNonFunctionTool(tools []bfschemas.ResponsesTool) bool {
	for i := range tools {
		if tools[i].Type != bfschemas.ResponsesToolTypeFunction {
			return true
		}
	}
	return false
}

func hasFunctionTool(tools []bfschemas.ResponsesTool, name string) bool {
	for i := range tools {
		if tools[i].Type == bfschemas.ResponsesToolTypeFunction && tools[i].Name != nil && *tools[i].Name == name {
			return true
		}
	}
	return false
}

// instructionsAsSystem moves the caller's instructions to a system message at
// the front of the input: bifrost builds chat messages from the input only.
func instructionsAsSystem(bfReq *bfschemas.BifrostResponsesRequest) {
	if bfReq.Params == nil || bfReq.Params.Instructions == nil || *bfReq.Params.Instructions == "" {
		return
	}
	system := bfschemas.ResponsesMessage{
		Type:    bfschemas.Ptr(bfschemas.ResponsesMessageTypeMessage),
		Role:    bfschemas.Ptr(bfschemas.ResponsesInputMessageRoleSystem),
		Content: &bfschemas.ResponsesMessageContent{ContentStr: bfReq.Params.Instructions},
	}
	bfReq.Input = append([]bfschemas.ResponsesMessage{system}, bfReq.Input...)
	bfReq.Params.Instructions = nil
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
	bfReq.Params.Tools = forced
}

// toolChoiceModeAsString sends an object-form mode choice ({"type":"none"})
// as its string: bifrost turns every object choice into "any" for Mistral,
// which would force a tool call the caller ruled out.
func toolChoiceModeAsString(bfReq *bfschemas.BifrostResponsesRequest) {
	if bfReq.Params == nil || bfReq.Params.ToolChoice == nil || bfReq.Params.ToolChoice.ResponsesToolChoiceStruct == nil {
		return
	}
	switch mode := bfReq.Params.ToolChoice.ResponsesToolChoiceStruct.Type; mode {
	case bfschemas.ResponsesToolChoiceTypeNone, bfschemas.ResponsesToolChoiceTypeAuto,
		bfschemas.ResponsesToolChoiceTypeAny, bfschemas.ResponsesToolChoiceTypeRequired:
		bfReq.Params.ToolChoice = &bfschemas.ResponsesToolChoice{ResponsesToolChoiceStr: bfschemas.Ptr(string(mode))}
	default:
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
// the provider pinned to the credential, and reports the parameters it dropped.
func (r *BifrostRouter) prepareTranslated(ctx context.Context, call translatedResponses) (*bfschemas.BifrostContext, *bfschemas.BifrostResponsesRequest, error) {
	bfCtx := bfschemas.NewBifrostContext(withCredential(ctx, call.cred), time.Time{})
	bfReq, err := buildResponsesRequest(bfCtx, call)
	if err != nil {
		return nil, nil, classifyRequestBuildError(ctx, err)
	}
	dropped, err := applyResponsesPolicy(call, bfReq)
	if err != nil {
		return nil, nil, classifyRequestBuildError(ctx, err)
	}
	recordParamsDropped(ctx, dropped)
	bfReq.Provider = r.pinnedProvider(call.cred, bfReq.Provider)
	return bfCtx, bfReq, nil
}

// dispatchResponsesTranslated serves a non-streaming /v1/responses request for
// a provider without a Responses route: bifrost converts it to the provider's
// own call and the answer back to a Responses object.
func (r *BifrostRouter) dispatchResponsesTranslated(ctx context.Context, call translatedResponses) (*domain.Response, error) {
	bfCtx, bfReq, err := r.prepareTranslated(ctx, call)
	if err != nil {
		return nil, err
	}
	if endpoint, err := bedrockConverseEndpoint(call.cred, call.model, r.endpointPolicy); err != nil {
		return nil, err
	} else if endpoint != "" {
		return dispatchResponsesConverse(ctx, converseResponses{call: call, bfReq: bfReq, endpoint: bedrockEndpoint{url: endpoint, http: r.bedrockHTTP}})
	}
	if answersInChat(call) {
		return r.dispatchResponsesAsChat(ctx, chatCall{bfCtx: bfCtx, call: call, bfReq: bfReq})
	}
	asked, err := prepareOwnConverter(bfCtx, bfReq, call.cred)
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
	asked.liftResponses(resp)
	settleResponse(resp)
	return &domain.Response{
		Body:       publicWireBody(resp),
		StatusCode: http.StatusOK,
		Usage:      extractResponsesUsage(resp, webSearchStepsOf(call.cred.ProviderID)),
	}, nil
}

// prepareOwnConverter readies a request for a provider bifrost converts
// Responses for itself: its schema, its thinking, then Bedrock's attachments. It returns the
// schema tool the model was asked to call.
func prepareOwnConverter(bfCtx *bfschemas.BifrostContext, bfReq *bfschemas.BifrostResponsesRequest, cred domain.Credential) (askedTool, error) {
	asked, err := settleResponsesSchema(bfReq, bedrockModelID(bfReq.Model, cred))
	if err != nil {
		return "", classifyRequestBuildError(bfCtx, err)
	}
	settleResponsesThinking(bfCtx, bfReq, bedrockModelID(bfReq.Model, cred))
	return asked, prepareBedrockMessages(bfCtx, bfReq, cred)
}

// dispatchResponsesTranslatedStream is the streaming sibling: the provider's
// chat stream comes back as Responses events.
func (r *BifrostRouter) dispatchResponsesTranslatedStream(ctx context.Context, call translatedResponses) (domain.StreamIterator, error) {
	bfCtx, bfReq, err := r.prepareTranslated(ctx, call)
	if err != nil {
		return nil, err
	}
	if endpoint, err := bedrockConverseEndpoint(call.cred, call.model, r.endpointPolicy); err != nil {
		return nil, err
	} else if endpoint != "" {
		return dispatchResponsesConverseStream(ctx, converseResponses{call: call, bfReq: bfReq, endpoint: bedrockEndpoint{url: endpoint, http: r.bedrockHTTP}})
	}
	if answersInChat(call) {
		return r.dispatchResponsesAsChatStream(ctx, chatCall{bfCtx: bfCtx, call: call, bfReq: bfReq})
	}
	asked, err := prepareOwnConverter(bfCtx, bfReq, call.cred)
	if err != nil {
		return nil, err
	}
	ch, berr := r.bf.ResponsesStreamRequest(bfCtx, bfReq)
	if berr != nil {
		return nil, openError(ctx, berr, bifrostResponseHeaders(bfCtx))
	}
	if err := emptyStream(ch); err != nil {
		return nil, err
	}
	it := newTranslatedResponsesIterator(ch, call.model)
	it.wantsUsage = call.provider == bfschemas.Bedrock
	it.gemini = isGemini(call.cred, call.model)
	it.searchSteps = webSearchStepsOf(call.cred.ProviderID)
	it.asked = asked.responsesStream()
	return it, nil
}
