package providers

import (
	"context"

	"github.com/aws/aws-sdk-go-v2/aws"
	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// prepareAnthropicAttachments rewrites the blocks of an Anthropic body that do
// not survive its conversion to the Responses shape or that Bedrock refuses,
// and holds the documents of its tool results until that conversion is done.
func prepareAnthropicAttachments(ctx context.Context, messages []bfanthropic.AnthropicMessage) heldDocuments {
	for i := range messages {
		content := &messages[i].Content
		content.ContentBlocks = withContentDocumentsOpened(content.ContentBlocks)
		for j := range content.ContentBlocks {
			block := &content.ContentBlocks[j]
			switch {
			case block.Type == bfanthropic.AnthropicContentBlockTypeCompaction:
				*block = compactionText(block)
			case block.Type == bfanthropic.AnthropicContentBlockTypeToolResult && block.Content != nil:
				block.Content.ContentBlocks = withContentDocumentsOpened(block.Content.ContentBlocks)
			case messages[i].Role != bfanthropic.AnthropicMessageRoleUser && isAnthropicAttachment(block):
				*block = anthropicText(roleLeftOut(ctx, anthropicAttachment(block)), block.CacheControl)
			}
		}
	}
	return holdToolDocuments(messages)
}

func isAnthropicAttachment(block *bfanthropic.AnthropicContentBlock) bool {
	return block.Type == bfanthropic.AnthropicContentBlockTypeImage || block.Type == bfanthropic.AnthropicContentBlockTypeDocument
}

// compactionText is the summary a compacted conversation starts from, as the
// text it was written from.
func compactionText(block *bfanthropic.AnthropicContentBlock) bfanthropic.AnthropicContentBlock {
	summary := ""
	if block.Content != nil {
		summary = aws.ToString(block.Content.ContentStr)
	}
	return anthropicText(summary, block.CacheControl)
}

// withContentDocumentsOpened puts the texts and images of a document whose
// source is "content" in its place. A cache marker stays on the last of them.
func withContentDocumentsOpened(blocks []bfanthropic.AnthropicContentBlock) []bfanthropic.AnthropicContentBlock {
	var opened []bfanthropic.AnthropicContentBlock
	for i, block := range blocks {
		inner := contentDocumentBlocks(&block)
		if inner == nil {
			if opened != nil {
				opened = append(opened, block)
			}
			continue
		}
		if opened == nil {
			opened = append(make([]bfanthropic.AnthropicContentBlock, 0, len(blocks)+len(inner)), blocks[:i]...)
		}
		if block.CacheControl != nil {
			inner[len(inner)-1].CacheControl = block.CacheControl
		}
		opened = append(opened, inner...)
	}
	if opened == nil {
		return blocks
	}
	return opened
}

func contentDocumentBlocks(block *bfanthropic.AnthropicContentBlock) []bfanthropic.AnthropicContentBlock {
	if block.Type != bfanthropic.AnthropicContentBlockTypeDocument || block.Source == nil || block.Source.SourceObj == nil {
		return nil
	}
	var content bfanthropic.AnthropicContent
	if raw := block.Source.SourceObj.Content; len(raw) == 0 || content.UnmarshalJSON(raw) != nil {
		return nil
	}
	if text := aws.ToString(content.ContentStr); text != "" {
		return []bfanthropic.AnthropicContentBlock{anthropicText(text, nil)}
	}
	if len(content.ContentBlocks) == 0 {
		return nil
	}
	return content.ContentBlocks
}

// heldDocuments are the documents of tool results, by the text that stands in
// for each while the request is converted. The conversion keeps that pointer.
type heldDocuments map[*string]bfschemas.ResponsesMessageContentBlock

func holdToolDocuments(messages []bfanthropic.AnthropicMessage) heldDocuments {
	held := heldDocuments{}
	eachToolResultDocument(messages, func(block *bfanthropic.AnthropicContentBlock) {
		document := bfschemas.ResponsesMessageContentBlock{
			Type:                                  bfschemas.ResponsesInputMessageContentBlockTypeFile,
			CacheControl:                          block.CacheControl,
			ResponsesInputMessageContentBlockFile: anthropicDocumentFile(block),
		}
		*block = anthropicText("document", block.CacheControl)
		held[block.Text] = document
	})
	return held
}

// restore puts each held document back in its tool output.
func (h heldDocuments) restore(items []bfschemas.ResponsesMessage) {
	if len(h) == 0 {
		return
	}
	for i := range items {
		if items[i].ResponsesToolMessage == nil || items[i].Output == nil {
			continue
		}
		blocks := items[i].Output.ResponsesFunctionToolCallOutputBlocks
		for j := range blocks {
			if document, ok := h[blocks[j].Text]; ok {
				blocks[j] = document
			}
		}
	}
}

func anthropicDocumentFile(block *bfanthropic.AnthropicContentBlock) *bfschemas.ResponsesInputMessageContentBlockFile {
	file := &bfschemas.ResponsesInputMessageContentBlockFile{Filename: block.Title}
	if block.Source == nil || block.Source.SourceObj == nil {
		return file
	}
	source := block.Source.SourceObj
	file.FileURL, file.FileType, file.FileData = source.URL, source.MediaType, source.Data
	return file
}
