package providers

import (
	"context"
	"fmt"
	"slices"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Bifrost's own Bedrock conversions drop some attachments without an error and
// guess the format of others. These hand them over read: inline, with the
// format stated, so there is nothing left to fetch, to guess or to drop.

// prepareBedrockChat prepares the attachments of a chat request bifrost
// converts for Bedrock. It leaves every other provider's request alone.
func prepareBedrockChat(ctx context.Context, req *bfschemas.BifrostChatRequest, cred domain.Credential) error {
	if req.Provider != bfschemas.Bedrock {
		return nil
	}
	attached := newAttachments(ctx, bifrostToolMedia(req.Model, bedrockModelID(req.Model, cred)))
	// Bifrost sends a system message that stands alone as the user's.
	alone := len(req.Input) == 1 && req.Input[0].Role != bfschemas.ChatMessageRoleAssistant
	var messages []bfschemas.ChatMessage
	var lifted []bfschemas.ChatContentBlock
	flush := func() {
		if len(lifted) > 0 {
			messages = append(messages, bfschemas.ChatMessage{
				Role: bfschemas.ChatMessageRoleUser, Content: &bfschemas.ChatMessageContent{ContentBlocks: lifted},
			})
			lifted = nil
		}
	}
	for _, m := range req.Input {
		switch {
		case m.Role == bfschemas.ChatMessageRoleTool:
			lifted = append(lifted, attached.prepareToolMessage(m)...)
		case m.Role == bfschemas.ChatMessageRoleUser || alone:
			flush()
			if err := attached.prepareUserMessage(m); err != nil {
				return err
			}
		default:
			flush()
			m = attached.asText(m)
		}
		messages = append(messages, m)
	}
	flush()
	req.Input = messages
	return nil
}

func (a *attachments) prepareToolMessage(m bfschemas.ChatMessage) (lifted []bfschemas.ChatContentBlock) {
	if m.Content == nil {
		return nil
	}
	call := a.toolCall(toolCallID(m))
	for i := range m.Content.ContentBlocks {
		if block := &m.Content.ContentBlocks[i]; !isTextPart(block) {
			*block = call.read(block).chatBlock(block.CacheControl)
		}
	}
	for _, part := range call.lifted {
		lifted = append(lifted, part.chatBlock(nil))
	}
	return lifted
}

func (a *attachments) prepareUserMessage(m bfschemas.ChatMessage) error {
	if m.Content == nil {
		return nil
	}
	first, hasText := -1, false
	for i := range m.Content.ContentBlocks {
		block := &m.Content.ContentBlocks[i]
		if isTextPart(block) {
			hasText = hasText || aws.ToString(block.Text) != ""
			continue
		}
		part, err := a.inUserMessage(block)
		if err != nil {
			return err
		}
		if part.document != nil && first < 0 {
			first = i
		}
		*block = part.chatBlock(block.CacheControl)
	}
	if first >= 0 && !hasText {
		m.Content.ContentBlocks = slices.Insert(m.Content.ContentBlocks, first, textBlock(attachedFileLine, nil))
	}
	return nil
}

func (p conversePart) chatBlock(cache *bfschemas.CacheControl) bfschemas.ChatContentBlock {
	switch {
	case p.image != nil:
		return bfschemas.ChatContentBlock{
			Type: bfschemas.ChatContentBlockTypeImage, CacheControl: cache,
			ImageURLStruct: &bfschemas.ChatInputImage{URL: p.dataURL()},
		}
	case p.document != nil:
		return bfschemas.ChatContentBlock{
			Type: bfschemas.ChatContentBlockTypeFile, CacheControl: cache,
			File: &bfschemas.ChatInputFile{
				Filename: p.document.Name, FileType: aws.String(string(p.document.Format)), FileData: aws.String(p.dataURL()),
			},
		}
	default:
		return textBlock(p.text, cache)
	}
}

// prepareBedrockMessages does the same for a /v1/messages request, which
// bifrost converts from the Responses shape, and then carries its cache TTL.
func prepareBedrockMessages(bfCtx *bfschemas.BifrostContext, req *bfschemas.BifrostResponsesRequest, cred domain.Credential, body []byte) error {
	if req.Provider != bfschemas.Bedrock {
		return nil
	}
	attached := newAttachments(bfCtx, bifrostToolMedia(req.Model, bedrockModelID(req.Model, cred)))
	attached.takes = textOrPDF
	var items []bfschemas.ResponsesMessage
	var lifted []bfschemas.ResponsesMessageContentBlock
	flush := func() {
		if len(lifted) > 0 {
			items = append(items, bfschemas.ResponsesMessage{
				Type:    bfschemas.Ptr(bfschemas.ResponsesMessageTypeMessage),
				Role:    bfschemas.Ptr(bfschemas.ResponsesInputMessageRoleUser),
				Content: &bfschemas.ResponsesMessageContent{ContentBlocks: lifted},
			})
			lifted = nil
		}
	}
	for _, item := range req.Input {
		if item.ResponsesToolMessage != nil && item.Output != nil {
			lifted = append(lifted, attached.prepareToolOutput(item)...)
		} else {
			flush()
			if err := attached.prepareItem(item); err != nil {
				return err
			}
		}
		items = append(items, item)
	}
	flush()
	req.Input = textForDocumentItems(items)
	return carryBedrockCacheTTL(bfCtx, req, body)
}

func (a *attachments) prepareToolOutput(item bfschemas.ResponsesMessage) (lifted []bfschemas.ResponsesMessageContentBlock) {
	call := a.toolCall(aws.ToString(item.CallID))
	blocks := item.Output.ResponsesFunctionToolCallOutputBlocks
	for i := range blocks {
		if read := asChatAttachment(&blocks[i]); read != nil {
			part := call.read(read)
			blocks[i] = part.responsesBlock(blocks[i].CacheControl)
		}
	}
	for _, part := range call.lifted {
		lifted = append(lifted, part.responsesBlock(nil))
	}
	return lifted
}

func (a *attachments) prepareItem(item bfschemas.ResponsesMessage) error {
	if item.Content == nil {
		return nil
	}
	for i := range item.Content.ContentBlocks {
		block := &item.Content.ContentBlocks[i]
		if read := asChatAttachment(block); read != nil {
			part, err := a.inUserMessage(read)
			if err != nil {
				return err
			}
			*block = part.responsesBlock(block.CacheControl)
		}
	}
	return nil
}

// textForDocumentItems adds a line to each user turn that has a document and
// no text of its own. The items of a turn follow each other, a block in each.
func textForDocumentItems(items []bfschemas.ResponsesMessage) []bfschemas.ResponsesMessage {
	document, hasText := -1, false
	closeTurn := func() {
		if document >= 0 && !hasText {
			content := items[document].Content
			content.ContentBlocks = slices.Insert(content.ContentBlocks, 0, conversePart{text: attachedFileLine}.responsesBlock(nil))
		}
		document, hasText = -1, false
	}
	for i, item := range items {
		if item.ResponsesToolMessage != nil && item.Output != nil {
			continue
		}
		if item.Role == nil || *item.Role != bfschemas.ResponsesInputMessageRoleUser {
			closeTurn()
			continue
		}
		if item.Content == nil {
			continue
		}
		hasText = hasText || aws.ToString(item.Content.ContentStr) != ""
		for _, block := range item.Content.ContentBlocks {
			hasText = hasText || aws.ToString(block.Text) != ""
			if block.ResponsesInputMessageContentBlockFile != nil && document < 0 {
				document = i
			}
		}
	}
	closeTurn()
	return items
}

// asChatAttachment is the image or file a Responses block carries, nil for any
// other block.
func asChatAttachment(block *bfschemas.ResponsesMessageContentBlock) *bfschemas.ChatContentBlock {
	switch block.Type {
	case bfschemas.ResponsesInputMessageContentBlockTypeImage:
		image := &bfschemas.ChatInputImage{}
		if source := block.ResponsesInputMessageContentBlockImage; source != nil {
			image.URL = aws.ToString(source.ImageURL)
		}
		return &bfschemas.ChatContentBlock{Type: bfschemas.ChatContentBlockTypeImage, ImageURLStruct: image}
	case bfschemas.ResponsesInputMessageContentBlockTypeFile:
		file := &bfschemas.ChatInputFile{}
		if source := block.ResponsesInputMessageContentBlockFile; source != nil {
			file.FileData, file.FileURL, file.Filename, file.FileType = source.FileData, source.FileURL, source.Filename, source.FileType
		}
		return &bfschemas.ChatContentBlock{Type: bfschemas.ChatContentBlockTypeFile, File: file}
	default:
		return nil
	}
}

func (p conversePart) responsesBlock(cache *bfschemas.CacheControl) bfschemas.ResponsesMessageContentBlock {
	switch {
	case p.image != nil:
		return bfschemas.ResponsesMessageContentBlock{
			Type: bfschemas.ResponsesInputMessageContentBlockTypeImage, CacheControl: cache,
			ResponsesInputMessageContentBlockImage: &bfschemas.ResponsesInputMessageContentBlockImage{ImageURL: aws.String(p.dataURL())},
		}
	case p.document != nil:
		fileType := "text/plain"
		if p.document.Format == brtypes.DocumentFormatPdf {
			fileType = "application/pdf"
		}
		return bfschemas.ResponsesMessageContentBlock{
			Type: bfschemas.ResponsesInputMessageContentBlockTypeFile, CacheControl: cache,
			ResponsesInputMessageContentBlockFile: &bfschemas.ResponsesInputMessageContentBlockFile{
				Filename: p.document.Name, FileType: &fileType, FileData: aws.String(p.dataURL()),
			},
		}
	default:
		return bfschemas.ResponsesMessageContentBlock{
			Type: bfschemas.ResponsesInputMessageContentBlockTypeText, Text: aws.String(p.text), CacheControl: cache,
		}
	}
}

// textOrPDF refuses a document format bifrost's Responses conversion cannot
// state: it would send the file as a PDF.
func textOrPDF(format brtypes.DocumentFormat) error {
	if format == brtypes.DocumentFormatPdf || slices.Contains(plainTextFormats, format) {
		return nil
	}
	return fmt.Errorf("a %s file cannot be sent through /v1/messages, send it as pdf or text", format)
}
