package providers

import (
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// Claude's reasoning on the Converse lane, in the shapes bifrost gives it on the
// public Bedrock lane. The signature goes with the text both ways: Claude checks
// it when the reasoning comes back beside a tool result.

// signedReasoningBlocks maps an assistant message's signed reasoning to Converse
// blocks. Reasoning without a signature, or with another kind of it, such as
// Gemini's, is another model's and is left out.
func signedReasoningBlocks(details []bfschemas.ChatReasoningDetails) []brtypes.ContentBlock {
	var blocks []brtypes.ContentBlock
	for i := range details {
		if details[i].Signature == nil || details[i].Type != bfschemas.BifrostReasoningDetailsTypeText {
			continue
		}
		// Claude may sign reasoning it leaves the text out of, and Bedrock wants
		// the text field all the same.
		text := stringOf(details[i].Text)
		blocks = append(blocks, &brtypes.ContentBlockMemberReasoningContent{
			Value: &brtypes.ReasoningContentBlockMemberReasoningText{
				Value: brtypes.ReasoningTextBlock{Text: &text, Signature: details[i].Signature},
			},
		})
	}
	return blocks
}

// addReasoning puts one reasoning block of an answer on the assistant message.
func addReasoning(assistant *bfschemas.ChatAssistantMessage, block brtypes.ReasoningContentBlock) {
	reasoning, ok := block.(*brtypes.ReasoningContentBlockMemberReasoningText)
	if !ok {
		return
	}
	assistant.ReasoningDetails = append(assistant.ReasoningDetails, bfschemas.ChatReasoningDetails{
		Index:     len(assistant.ReasoningDetails),
		Type:      bfschemas.BifrostReasoningDetailsTypeText,
		Text:      reasoning.Value.Text,
		Signature: reasoning.Value.Signature,
	})
	if text := reasoning.Value.Text; text != nil {
		if assistant.Reasoning != nil {
			joined := *assistant.Reasoning + "\n" + *text
			text = &joined
		}
		assistant.Reasoning = text
	}
}

// reasoningDelta maps one streamed piece of reasoning, its text or its signature.
func reasoningDelta(delta brtypes.ReasoningContentBlockDelta) (*bfschemas.ChatStreamResponseChoiceDelta, bool) {
	detail := bfschemas.ChatReasoningDetails{Type: bfschemas.BifrostReasoningDetailsTypeText}
	out := &bfschemas.ChatStreamResponseChoiceDelta{}
	switch d := delta.(type) {
	case *brtypes.ReasoningContentBlockDeltaMemberText:
		out.Reasoning, detail.Text = &d.Value, &d.Value
	case *brtypes.ReasoningContentBlockDeltaMemberSignature:
		detail.Signature = &d.Value
	default:
		return nil, false
	}
	out.ReasoningDetails = []bfschemas.ChatReasoningDetails{detail}
	return out, true
}
