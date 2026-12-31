package providers

import (
	"bytes"
	"context"
	"fmt"
	"net/http"

	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// answersInChat reports whether a converted Responses call is a chat completion
// on the provider's wire. Anthropic, Bedrock and Gemini have converters of their
// own, which Claude on Azure and both families on Vertex share.
func answersInChat(call translatedResponses) bool {
	switch call.cred.ProviderID {
	case domain.ProviderAzure:
		return !isClaudeOnAzure(call.cred, call.model)
	case domain.ProviderGemini:
		return false
	case domain.ProviderVertex:
		return call.provider == bfschemas.Vertex && !bfschemas.IsAnthropicModel(call.model) &&
			!bfschemas.IsGeminiModel(call.model) && !bfschemas.IsGemmaModel(call.model) && !bfschemas.IsAllDigitsASCII(call.model)
	default:
		_, converted := policyLaneFor(call.provider)
		return !converted
	}
}

// chatFromResponses is the chat request a Responses request stands for, with the
// attachments bifrost's conversion leaves out.
func chatFromResponses(ctx context.Context, bfReq *bfschemas.BifrostResponsesRequest) (*bfschemas.BifrostChatRequest, error) {
	refusalsAsText(bfReq.Input)
	chat := bfReq.ToChatRequest()
	if chat == nil {
		return nil, classifyRequestBuildError(ctx, fmt.Errorf("responses body could not be converted to a chat request"))
	}
	restoreResponsesAttachments(bfReq, chat)
	return chat, nil
}

// refusalsAsText turns the refusals of earlier turns into text. Bifrost's
// conversion keeps such a part and drops the words in it.
func refusalsAsText(input []bfschemas.ResponsesMessage) {
	for i := range input {
		if input[i].Content == nil {
			continue
		}
		blocks := input[i].Content.ContentBlocks
		for j := range blocks {
			if refusal := blocks[j].ResponsesOutputMessageContentRefusal; refusal != nil && blocks[j].Text == nil {
				blocks[j] = bfschemas.ResponsesMessageContentBlock{Type: bfschemas.ResponsesInputMessageContentBlockTypeText, Text: &refusal.Refusal}
			}
		}
	}
}

// chatCall is a Responses call on its way to a provider's chat route.
type chatCall struct {
	bfCtx *bfschemas.BifrostContext
	call  translatedResponses
	bfReq *bfschemas.BifrostResponsesRequest
}

// dispatchResponsesAsChat sends the call as a chat completion and gives the
// answer back as a Responses object.
func (r *BifrostRouter) dispatchResponsesAsChat(ctx context.Context, c chatCall) (*domain.Response, error) {
	chat, err := chatFromResponses(ctx, c.bfReq)
	if err != nil {
		return nil, err
	}
	if err := (mistralChat{bfCtx: c.bfCtx, bfReq: chat, cred: c.call.cred, asked: c.call.req.Body}).settle(ctx); err != nil {
		return nil, err
	}
	answer, berr := r.completeChat(c.bfCtx, chat, c.call.cred)
	if _, unread := bfSchemaParseFailure(berr); unread {
		if answer = chatAfterByteOrderMark(berr); answer == nil {
			return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(c.bfCtx))
		}
	} else if berr != nil {
		if forwarded, ok := r.responseFromBifrostError(berr, c.bfCtx, c.call.req.Type); ok {
			return forwarded, nil
		}
		return nil, errFromBifrost(ctx, berr, bifrostResponseHeaders(c.bfCtx))
	}
	resp := responsesFromChat(answer)
	settleResponse(resp)
	return &domain.Response{Body: publicWireBody(resp), StatusCode: http.StatusOK, Usage: extractResponsesUsage(resp, webSearchStepsOf(c.call.cred.ProviderID))}, nil
}

// chatAfterByteOrderMark is the chat answer Bifrost could not read because of
// the byte order mark before it, or nil. Its raw body would reach the caller of
// /v1/responses as a chat completion.
func chatAfterByteOrderMark(berr *bfschemas.BifrostError) *bfschemas.BifrostChatResponse {
	body, ok := extractRawResponseBytes(berr.ExtraFields.RawResponse)
	if !ok {
		return nil
	}
	var answer bfschemas.BifrostChatResponse
	if sonic.Unmarshal(bytes.TrimPrefix(body, []byte(byteOrderMark)), &answer) != nil {
		return nil
	}
	return &answer
}

// dispatchResponsesAsChatStream is the streaming sibling. Mistral's chat stream
// is read by its own lane, as on /v1/chat/completions.
func (r *BifrostRouter) dispatchResponsesAsChatStream(ctx context.Context, c chatCall) (domain.StreamIterator, error) {
	chat, err := chatFromResponses(ctx, c.bfReq)
	if err != nil {
		return nil, err
	}
	if usesMistralStreamLane(c.call.cred, chat.Provider) {
		ch, cancel, err := r.startMistralChat(ctx, mistralStreamCall{bfCtx: c.bfCtx, bfReq: chat, cred: c.call.cred, asked: c.call.req.Body})
		if err != nil {
			return nil, err
		}
		it := newTranslatedResponsesIterator(ch, c.call.model)
		it.cancel = cancel
		return it, nil
	}
	if err := (mistralChat{bfCtx: c.bfCtx, bfReq: chat, cred: c.call.cred, asked: c.call.req.Body}).settleStream(ctx); err != nil {
		return nil, err
	}
	if usesFinishReasonStreamLane(c.bfCtx, c.call.cred, chat) {
		ch, cancel, err := r.startFinishReasonStream(ctx, finishReasonCall{bfCtx: c.bfCtx, cred: c.call.cred, bfReq: chat})
		if err != nil {
			return nil, err
		}
		it := newTranslatedResponsesIterator(ch, c.call.model)
		it.cancel = cancel
		return it, nil
	}
	ch, berr := r.streamChat(c.bfCtx, chat, c.call.cred)
	if berr != nil {
		return nil, openError(ctx, berr, bifrostResponseHeaders(c.bfCtx))
	}
	if err := emptyStream(ch); err != nil {
		return nil, err
	}
	return newTranslatedResponsesIterator(ch, c.call.model), nil
}
