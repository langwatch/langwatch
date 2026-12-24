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
	chat := chatPreparation{
		attached: newBifrostAttachments(ctx, req.Model, cred),
		// Bifrost sends a system message that stands alone as the user's.
		alone: len(req.Input) == 1 && req.Input[0].Role != bfschemas.ChatMessageRoleAssistant,
	}
	for i := range req.Input {
		if err := chat.add(req.Input[i]); err != nil {
			return err
		}
	}
	chat.flush()
	req.Input = chat.messages
	return nil
}

func newBifrostAttachments(ctx context.Context, model string, cred domain.Credential) *attachments {
	resolved := bedrockModelID(model, cred)
	attached := newAttachments(ctx, bifrostToolMedia(model, resolved))
	attached.loadsToolImages = true
	return attached
}

// chatPreparation is the conversation under construction. lifted holds the
// attachments that wait for the last tool result of their turn.
type chatPreparation struct {
	attached *attachments
	alone    bool
	messages []bfschemas.ChatMessage
	lifted   []bfschemas.ChatContentBlock
}

func (c *chatPreparation) add(m bfschemas.ChatMessage) error {
	switch {
	case m.Role == bfschemas.ChatMessageRoleTool:
		c.lifted = append(c.lifted, c.attached.prepareToolMessage(m)...)
	case m.Role == bfschemas.ChatMessageRoleUser || c.alone:
		c.flush()
		if err := c.attached.prepareUserMessage(m.Content); err != nil {
			return err
		}
	default:
		c.flush()
		m = c.attached.asText(m)
	}
	c.messages = append(c.messages, m)
	return nil
}

func (c *chatPreparation) flush() {
	if len(c.lifted) > 0 {
		c.messages = append(c.messages, bfschemas.ChatMessage{
			Role: bfschemas.ChatMessageRoleUser, Content: &bfschemas.ChatMessageContent{ContentBlocks: c.lifted},
		})
		c.lifted = nil
	}
}

func (a *attachments) prepareToolMessage(m bfschemas.ChatMessage) (lifted []bfschemas.ChatContentBlock) {
	if m.Content == nil {
		return nil
	}
	call := a.toolCall(toolCallID(m))
	for i := range m.Content.ContentBlocks {
		if block := &m.Content.ContentBlocks[i]; !isTextPart(block) {
			*block = call.read(block).chatBlock(nil)
		}
	}
	for _, part := range call.lifted {
		lifted = append(lifted, part.chatBlock(nil))
	}
	return lifted
}

func (a *attachments) prepareUserMessage(content *bfschemas.ChatMessageContent) error {
	if content == nil {
		return nil
	}
	for i := range content.ContentBlocks {
		block := &content.ContentBlocks[i]
		if isTextPart(block) {
			continue
		}
		part, err := a.inUserMessage(block)
		if err != nil {
			return err
		}
		*block = part.chatBlock(block.CacheControl)
	}
	isFile := func(block bfschemas.ChatContentBlock) bool { return block.File != nil }
	hasText := func(block bfschemas.ChatContentBlock) bool { return aws.ToString(block.Text) != "" }
	if slices.ContainsFunc(content.ContentBlocks, isFile) && !slices.ContainsFunc(content.ContentBlocks, hasText) {
		content.ContentBlocks = slices.Insert(content.ContentBlocks, 0, textBlock(attachedFileLine, nil))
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

// prepareBedrockMessages does the same for a /v1/messages or /v1/responses
// request, which bifrost converts from the Responses shape.
func prepareBedrockMessages(bfCtx *bfschemas.BifrostContext, req *bfschemas.BifrostResponsesRequest, cred domain.Credential) error {
	if req.Provider != bfschemas.Bedrock {
		return nil
	}
	attached := newBifrostAttachments(bfCtx, req.Model, cred)
	attached.takes = textOrPDF
	nova := converseModelFor(req.Model, bedrockModelID(req.Model, cred)).cache.textOnly
	var items []bfschemas.ResponsesMessage
	var lifted []bfschemas.ResponsesMessageContentBlock
	for i := range req.Input {
		item := req.Input[i]
		if nova {
			dropAttachmentMarkers(&item)
		}
		if item.ResponsesToolMessage != nil && item.Output != nil {
			lifted = append(lifted, attached.prepareToolOutput(item)...)
			items = append(items, item)
			continue
		}
		items, lifted = append(items, liftedItem(lifted)...), nil
		if err := attached.prepareItem(item); err != nil {
			return err
		}
		items = append(items, item)
	}
	items = append(items, liftedItem(lifted)...)
	textForDocumentItems(items)
	req.Input = items
	return nil
}

func liftedItem(lifted []bfschemas.ResponsesMessageContentBlock) []bfschemas.ResponsesMessage {
	if len(lifted) == 0 {
		return nil
	}
	return []bfschemas.ResponsesMessage{{
		Type:    bfschemas.Ptr(bfschemas.ResponsesMessageTypeMessage),
		Role:    bfschemas.Ptr(bfschemas.ResponsesInputMessageRoleUser),
		Content: &bfschemas.ResponsesMessageContent{ContentBlocks: lifted},
	}}
}

// dropAttachmentMarkers removes the cache markers Nova refuses: those on a tool
// result, an image or a file.
func dropAttachmentMarkers(item *bfschemas.ResponsesMessage) {
	if item.ResponsesToolMessage != nil && item.Output != nil {
		item.CacheControl = nil
	}
	if item.Content == nil {
		return
	}
	for i := range item.Content.ContentBlocks {
		if block := &item.Content.ContentBlocks[i]; asChatAttachment(block) != nil {
			block.CacheControl = nil
		}
	}
}

func (a *attachments) prepareToolOutput(item bfschemas.ResponsesMessage) (lifted []bfschemas.ResponsesMessageContentBlock) {
	call := a.toolCall(aws.ToString(item.CallID))
	blocks := item.Output.ResponsesFunctionToolCallOutputBlocks
	for i := range blocks {
		if read := asChatAttachment(&blocks[i]); read != nil {
			blocks[i] = call.read(read).responsesBlock(nil)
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
func textForDocumentItems(items []bfschemas.ResponsesMessage) {
	turn := userTurn{}
	for i := range items {
		switch item := &items[i]; {
		case item.ResponsesToolMessage != nil && item.Output != nil:
			// A tool result is part of the user's turn, and none of its text.
		case item.Role != nil && *item.Role == bfschemas.ResponsesInputMessageRoleUser && item.Content != nil:
			turn.add(item.Content)
		default:
			turn.end()
		}
	}
	turn.end()
}

type userTurn struct {
	document *bfschemas.ResponsesMessageContent
	hasText  bool
}

func (u *userTurn) add(content *bfschemas.ResponsesMessageContent) {
	u.hasText = u.hasText || aws.ToString(content.ContentStr) != ""
	for i := range content.ContentBlocks {
		u.hasText = u.hasText || aws.ToString(content.ContentBlocks[i].Text) != ""
		if content.ContentBlocks[i].ResponsesInputMessageContentBlockFile != nil && u.document == nil {
			u.document = content
		}
	}
}

func (u *userTurn) end() {
	if u.document != nil && !u.hasText {
		line := conversePart{text: attachedFileLine}.responsesBlock(nil)
		u.document.ContentBlocks = slices.Insert(u.document.ContentBlocks, 0, line)
	}
	*u = userTurn{}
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
	return fmt.Errorf("a %s file cannot be sent to this model on this route, send it as pdf or text", format)
}
