package providers

import (
	"context"
	"errors"

	"github.com/aws/aws-sdk-go-v2/aws"
	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/herr"
)

// Bifrost's conversions drop some attachments without an error. The model then
// answers as if nothing was attached, so these are restored where the
// destination takes them and named in the text where it does not.

// noteToolResultDocuments replaces a document inside a tool result of an
// Anthropic body with a line that says so. The conversion to the Responses
// shape leaves the document out.
func noteToolResultDocuments(ctx context.Context, messages []bfanthropic.AnthropicMessage) {
	eachToolResultDocument(messages, func(block *bfanthropic.AnthropicContentBlock) {
		*block = anthropicText(toolLeftOut(ctx, anthropicAttachment(block), leftOutUnsupported), block.CacheControl)
	})
}

func eachToolResultDocument(messages []bfanthropic.AnthropicMessage, visit func(*bfanthropic.AnthropicContentBlock)) {
	for i := range messages {
		blocks := messages[i].Content.ContentBlocks
		for j := range blocks {
			if blocks[j].Type == bfanthropic.AnthropicContentBlockTypeToolResult && blocks[j].Content != nil {
				eachDocument(blocks[j].Content.ContentBlocks, visit)
			}
		}
	}
}

func eachDocument(blocks []bfanthropic.AnthropicContentBlock, visit func(*bfanthropic.AnthropicContentBlock)) {
	for i := range blocks {
		if blocks[i].Type == bfanthropic.AnthropicContentBlockTypeDocument {
			visit(&blocks[i])
		}
	}
}

func anthropicAttachment(block *bfanthropic.AnthropicContentBlock) attachment {
	return attachment{kind: string(block.Type), name: aws.ToString(block.Title)}
}

func anthropicText(text string, cache *bfschemas.CacheControl) bfanthropic.AnthropicContentBlock {
	return bfanthropic.AnthropicContentBlock{Type: bfanthropic.AnthropicContentBlockTypeText, Text: &text, CacheControl: cache}
}

// restoreResponsesFiles puts the URL and type of each file back on the chat
// request built from a Responses request: bifrost's ToChatRequest keeps only
// the data, name and id. Files keep their order through that conversion.
func restoreResponsesFiles(from *bfschemas.BifrostResponsesRequest, to *bfschemas.BifrostChatRequest) {
	files := responsesFiles(from.Input)
	for i := range to.Input {
		if to.Input[i].Content == nil {
			continue
		}
		for j := range to.Input[i].Content.ContentBlocks {
			if file := to.Input[i].Content.ContentBlocks[j].File; file != nil && len(files) > 0 {
				file.FileURL, file.FileType = files[0].FileURL, files[0].FileType
				files = files[1:]
			}
		}
	}
}

func responsesFiles(input []bfschemas.ResponsesMessage) []*bfschemas.ResponsesInputMessageContentBlockFile {
	var files []*bfschemas.ResponsesInputMessageContentBlockFile
	for i := range input {
		blocks := responsesBlocks(&input[i])
		for j := range blocks {
			if file := blocks[j].ResponsesInputMessageContentBlockFile; file != nil {
				files = append(files, file)
			}
		}
	}
	return files
}

// responsesBlocks are the blocks ToChatRequest reads for an item: its content,
// or a tool's output when it has none.
func responsesBlocks(item *bfschemas.ResponsesMessage) []bfschemas.ResponsesMessageContentBlock {
	if item.Content != nil && len(item.Content.ContentBlocks) > 0 {
		return item.Content.ContentBlocks
	}
	if item.ResponsesToolMessage != nil && item.Output != nil {
		return item.Output.ResponsesFunctionToolCallOutputBlocks
	}
	return nil
}

// refusalText is the sentence a refused request was given, without the code
// and structure around it.
func refusalText(err error) string {
	var refusal herr.E
	if errors.As(err, &refusal) {
		if message, ok := refusal.Meta["message"].(string); ok {
			return message
		}
	}
	return err.Error()
}
