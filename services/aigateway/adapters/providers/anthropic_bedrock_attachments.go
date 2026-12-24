package providers

import (
	"context"
	"encoding/base64"
	"slices"
	"strings"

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
		content.ContentBlocks = withDocumentsReady(content.ContentBlocks)
		for j := range content.ContentBlocks {
			block := &content.ContentBlocks[j]
			switch {
			case block.Type == bfanthropic.AnthropicContentBlockTypeCompaction:
				*block = compactionText(block)
			case block.Type == bfanthropic.AnthropicContentBlockTypeToolResult && block.Content != nil:
				block.Content.ContentBlocks = withDocumentsReady(block.Content.ContentBlocks)
			case messages[i].Role != bfanthropic.AnthropicMessageRoleUser && isAnthropicAttachment(block):
				*block = anthropicText(roleLeftOut(ctx, anthropicAttachment(block)), nil)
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

const earlierConversationLine = "[The earlier conversation is not included here.]"

// openCompacted readies a history that starts with its compaction: a line of
// the user stands before the summary, since Nova refuses the assistant as the
// first. A compaction that failed has no summary, and leaves no turn behind.
func openCompacted(messages []bfanthropic.AnthropicMessage) []bfanthropic.AnthropicMessage {
	messages = slices.DeleteFunc(messages, isFailedCompaction)
	first := slices.IndexFunc(messages, func(message bfanthropic.AnthropicMessage) bool {
		return message.Role != bfanthropic.AnthropicMessageRoleSystem
	})
	if first < 0 || messages[first].Role != bfanthropic.AnthropicMessageRoleAssistant ||
		!slices.ContainsFunc(messages[first].Content.ContentBlocks, isCompaction) {
		return messages
	}
	return slices.Insert(messages, first, bfanthropic.AnthropicMessage{
		Role:    bfanthropic.AnthropicMessageRoleUser,
		Content: bfanthropic.AnthropicContent{ContentBlocks: []bfanthropic.AnthropicContentBlock{anthropicText(earlierConversationLine, nil)}},
	})
}

func isCompaction(block bfanthropic.AnthropicContentBlock) bool {
	return block.Type == bfanthropic.AnthropicContentBlockTypeCompaction
}

func isFailedCompaction(message bfanthropic.AnthropicMessage) bool {
	blocks := message.Content.ContentBlocks
	return len(blocks) == 1 && isCompaction(blocks[0]) && aws.ToString(compactionText(&blocks[0]).Text) == ""
}

// withDocumentsReady puts the texts and images of a document whose source is
// "content" in its place, with its cache marker on the last of them. A "text"
// source becomes base64, so text that looks like base64 is not decoded later.
func withDocumentsReady(blocks []bfanthropic.AnthropicContentBlock) []bfanthropic.AnthropicContentBlock {
	if !slices.ContainsFunc(blocks, func(block bfanthropic.AnthropicContentBlock) bool { return documentSource(&block) != nil }) {
		return blocks
	}
	ready := make([]bfanthropic.AnthropicContentBlock, 0, len(blocks))
	for i := range blocks {
		block := blocks[i]
		source := documentSource(&block)
		if inner := contentDocumentBlocks(&block); inner != nil {
			if block.CacheControl != nil {
				inner[len(inner)-1].CacheControl = block.CacheControl
			}
			ready = append(ready, inner...)
			continue
		}
		if source != nil && source.Type == "text" {
			block.Source = &bfanthropic.AnthropicBlockSource{SourceObj: &bfanthropic.AnthropicSource{
				Type: "base64", MediaType: aws.String("text/plain"),
				Data: aws.String(base64.StdEncoding.EncodeToString([]byte(aws.ToString(source.Data)))),
			}}
		}
		ready = append(ready, block)
	}
	return ready
}

func documentSource(block *bfanthropic.AnthropicContentBlock) *bfanthropic.AnthropicSource {
	if block.Type != bfanthropic.AnthropicContentBlockTypeDocument || block.Source == nil {
		return nil
	}
	return block.Source.SourceObj
}

func contentDocumentBlocks(block *bfanthropic.AnthropicContentBlock) []bfanthropic.AnthropicContentBlock {
	source := documentSource(block)
	if source == nil {
		return nil
	}
	var content bfanthropic.AnthropicContent
	if raw := source.Content; len(raw) == 0 || content.UnmarshalJSON(raw) != nil {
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
		if source := documentSource(block); source != nil {
			document.FileID = source.FileID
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
	if source := documentSource(block); source != nil {
		file.FileURL, file.FileType, file.FileData = source.URL, source.MediaType, source.Data
		if source.Type == "base64" && !strings.HasPrefix(aws.ToString(source.Data), "data:") {
			file.FileData = aws.String("data:" + aws.ToString(source.MediaType) + ";base64," + aws.ToString(source.Data))
		}
	}
	return file
}
