package providers

import (
	"github.com/bytedance/sonic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// completeChat sends a whole chat completion. Mistral's reasoning models answer
// with a list of thinking and text parts, and Bifrost loses the thinking text,
// so a Mistral answer is folded from the bytes Mistral sent, as its stream is.
func (r *BifrostRouter) completeChat(bfCtx *bfschemas.BifrostContext, bfReq *bfschemas.BifrostChatRequest, cred domain.Credential) (*bfschemas.BifrostChatResponse, *bfschemas.BifrostError) {
	if cred.ProviderID != domain.ProviderMistral {
		return r.bf.ChatCompletionRequest(bfCtx, bfReq)
	}
	bfCtx.SetValue(bfschemas.BifrostContextKeySendBackRawResponse, true)
	resp, berr := r.bf.ChatCompletionRequest(bfCtx, bfReq)
	if berr != nil {
		// Errors keep the shape they have on every other chat provider.
		berr.ExtraFields.RawResponse = nil
		return nil, berr
	}
	foldMistralAnswer(resp)
	return resp, nil
}

// foldMistralAnswer gives every choice whose content came as a list a content
// string, with the thinking as reasoning, and takes the raw bytes off.
func foldMistralAnswer(resp *bfschemas.BifrostChatResponse) {
	raw, ok := rawResponseBytes(resp)
	if !ok {
		return
	}
	resp.ExtraFields.RawResponse = nil
	sent := gjson.GetBytes(raw, "choices").Array()
	for i := range resp.Choices {
		choice := resp.Choices[i].ChatNonStreamResponseChoice
		if choice == nil || i >= len(sent) || !sent[i].Get("message.content").IsArray() {
			continue
		}
		var message bfschemas.ChatMessage
		if err := sonic.UnmarshalString(foldMistralParts(sent[i].Get("message").Raw, ""), &message); err == nil {
			choice.Message = &message
		}
	}
}
