package providers

import (
	"crypto/rand"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// responsesFromChat turns a chat answer into a Responses answer. Bifrost's own
// conversion leaves out the text beside a tool call and the reason an answer was
// blocked, so the output items and the stop reason are read here.
func responsesFromChat(chat *bfschemas.BifrostChatResponse) *bfschemas.BifrostResponsesResponse {
	resp := chat.ToBifrostResponsesResponse()
	if resp == nil {
		return nil
	}
	resp.Output = nil
	for _, choice := range chat.Choices {
		if choice.ChatNonStreamResponseChoice != nil && choice.Message != nil {
			resp.Output = append(resp.Output, itemsOfMessage(choice.Message)...)
		}
		if resp.StopReason == nil {
			resp.StopReason = choice.FinishReason
		}
	}
	return resp
}

// itemsOfMessage lists an assistant message's items in the order the model wrote
// them: its reasoning, its text or refusal, then its tool calls.
func itemsOfMessage(message *bfschemas.ChatMessage) []bfschemas.ResponsesMessage {
	var items []bfschemas.ResponsesMessage
	assistant := message.ChatAssistantMessage
	if assistant != nil {
		if reasoning := reasoningOfMessage(assistant); reasoning != nil {
			items = append(items, *reasoning)
		}
	}
	if text := textOfMessage(message.Content); text != "" {
		items = append(items, *messageItem("msg_"+rand.Text(), "completed", outputTextPart(text)))
	}
	if assistant == nil {
		return items
	}
	if assistant.Refusal != nil && *assistant.Refusal != "" {
		items = append(items, *messageItem("msg_"+rand.Text(), "completed", refusalPart(*assistant.Refusal)))
	}
	for i := range assistant.ToolCalls {
		call := &assistant.ToolCalls[i]
		items = append(items, *functionCallItem("fc_"+rand.Text(), "completed", &bfschemas.ResponsesToolMessage{
			CallID: call.ID, Name: call.Function.Name, Arguments: &call.Function.Arguments,
		}))
	}
	return items
}

func textOfMessage(content *bfschemas.ChatMessageContent) string {
	if content == nil {
		return ""
	}
	if content.ContentStr != nil {
		return *content.ContentStr
	}
	var text strings.Builder
	for i := range content.ContentBlocks {
		if block := &content.ContentBlocks[i]; block.Type == bfschemas.ChatContentBlockTypeText && block.Text != nil {
			text.WriteString(*block.Text)
		}
	}
	return text.String()
}

// reasoningOfMessage keeps a signature even where the provider left the text
// out: Claude checks it when the reasoning comes back.
func reasoningOfMessage(assistant *bfschemas.ChatAssistantMessage) *bfschemas.ResponsesMessage {
	item := reasoningItemOf("rs_" + rand.Text())
	for i := range assistant.ReasoningDetails {
		detail := &assistant.ReasoningDetails[i]
		switch detail.Type {
		case bfschemas.BifrostReasoningDetailsTypeText:
			addReasoningText(item, stringOf(detail.Text), detail.Signature)
		case bfschemas.BifrostReasoningDetailsTypeSummary:
			if detail.Summary != nil {
				item.Summary = append(item.Summary, bfschemas.ResponsesReasoningSummary{Type: bfschemas.ResponsesReasoningContentBlockTypeSummaryText, Text: *detail.Summary})
			}
		case bfschemas.BifrostReasoningDetailsTypeEncrypted:
			item.EncryptedContent = detail.Data
		default:
		}
	}
	if len(assistant.ReasoningDetails) == 0 {
		addReasoningText(item, stringOf(assistant.Reasoning), nil)
	}
	if item.Content == nil && len(item.Summary) == 0 && item.EncryptedContent == nil {
		return nil
	}
	return item
}

func addReasoningText(item *bfschemas.ResponsesMessage, text string, signature *string) {
	if text == "" && signature == nil {
		return
	}
	if item.Content == nil {
		item.Content = &bfschemas.ResponsesMessageContent{}
	}
	item.Content.ContentBlocks = append(item.Content.ContentBlocks, bfschemas.ResponsesMessageContentBlock{
		Type: bfschemas.ResponsesOutputMessageContentTypeReasoning, Text: &text, Signature: signature,
	})
}

func reasoningItemOf(id string) *bfschemas.ResponsesMessage {
	return &bfschemas.ResponsesMessage{
		ID:                 &id,
		Type:               bfschemas.Ptr(bfschemas.ResponsesMessageTypeReasoning),
		ResponsesReasoning: &bfschemas.ResponsesReasoning{Summary: []bfschemas.ResponsesReasoningSummary{}},
	}
}

// messageItem is the assistant's message with one part, or none while it opens.
func messageItem(id, status string, part *bfschemas.ResponsesMessageContentBlock) *bfschemas.ResponsesMessage {
	blocks := []bfschemas.ResponsesMessageContentBlock{}
	if part != nil {
		blocks = append(blocks, *part)
	}
	return &bfschemas.ResponsesMessage{
		ID:      &id,
		Type:    bfschemas.Ptr(bfschemas.ResponsesMessageTypeMessage),
		Role:    bfschemas.Ptr(bfschemas.ResponsesInputMessageRoleAssistant),
		Status:  &status,
		Content: &bfschemas.ResponsesMessageContent{ContentBlocks: blocks},
	}
}

func functionCallItem(id, status string, call *bfschemas.ResponsesToolMessage) *bfschemas.ResponsesMessage {
	return &bfschemas.ResponsesMessage{
		ID:                   &id,
		Type:                 bfschemas.Ptr(bfschemas.ResponsesMessageTypeFunctionCall),
		Status:               &status,
		ResponsesToolMessage: call,
	}
}

func refusalPart(refusal string) *bfschemas.ResponsesMessageContentBlock {
	return &bfschemas.ResponsesMessageContentBlock{
		Type:                                 bfschemas.ResponsesOutputMessageContentTypeRefusal,
		ResponsesOutputMessageContentRefusal: &bfschemas.ResponsesOutputMessageContentRefusal{Refusal: refusal},
	}
}

func stringOf(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
