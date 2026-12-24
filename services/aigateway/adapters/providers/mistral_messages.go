package providers

import (
	"net/http"

	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// answerTranslatedMessages sends a whole /v1/messages call the way its provider
// takes it. A Mistral one goes out as the chat completion Mistral reads.
func (r *BifrostRouter) answerTranslatedMessages(bfCtx *bfschemas.BifrostContext, bfReq *bfschemas.BifrostResponsesRequest, cred domain.Credential) (*bfschemas.BifrostResponsesResponse, error) {
	if cred.ProviderID != domain.ProviderMistral {
		resp, berr := r.bf.ResponsesRequest(bfCtx, bfReq)
		if berr != nil {
			return nil, anthropicErrorFromBifrost(berr)
		}
		return resp, nil
	}
	chat, err := chatFromResponses(bfCtx, bfReq)
	if err == nil {
		err = mistralChat{bfCtx: bfCtx, bfReq: chat, cred: cred}.settle(bfCtx)
	}
	if err != nil {
		return nil, anthropicUpstreamError(http.StatusBadRequest, refusalText(err))
	}
	answer, berr := r.bf.ChatCompletionRequest(bfCtx, chat)
	if berr != nil {
		return nil, anthropicErrorFromBifrost(berr)
	}
	return answer.ToBifrostResponsesResponse(), nil
}

// prepareMistralDocuments readies the documents of an Anthropic body and holds
// those of its tool results, which the conversion to Responses leaves out.
func prepareMistralDocuments(messages []bfanthropic.AnthropicMessage) heldDocuments {
	for i := range messages {
		content := &messages[i].Content
		content.ContentBlocks = withDocumentsReady(content.ContentBlocks)
		for j := range content.ContentBlocks {
			block := &content.ContentBlocks[j]
			if block.Type == bfanthropic.AnthropicContentBlockTypeToolResult && block.Content != nil {
				block.Content.ContentBlocks = withDocumentsReady(block.Content.ContentBlocks)
			}
		}
	}
	return holdToolDocuments(messages)
}
