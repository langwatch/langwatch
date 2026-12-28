package providers

import (
	"errors"
	"fmt"
	"slices"

	"github.com/aws/aws-sdk-go-v2/aws"
	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
)

// openContentDocuments puts the text and image blocks of each document whose
// source is "content" in its place, in every message and tool result, with the
// document's cache marker on the last of them. One that cannot be carried is
// refused by its path in the body, never by its title.
func openContentDocuments(messages []bfanthropic.AnthropicMessage, toolImages bool) error {
	for i := range messages {
		path := fmt.Sprintf("messages.%d.content", i)
		blocks := messages[i].Content.ContentBlocks
		if err := openToolResultDocuments(blocks, path, !toolImages); err != nil {
			return err
		}
		opened, err := openDocuments(blocks, path, false)
		if err != nil {
			return err
		}
		messages[i].Content.ContentBlocks = opened
	}
	return nil
}

func openToolResultDocuments(blocks []bfanthropic.AnthropicContentBlock, path string, refuseImages bool) error {
	for j := range blocks {
		if blocks[j].Type != bfanthropic.AnthropicContentBlockTypeToolResult || blocks[j].Content == nil {
			continue
		}
		opened, err := openDocuments(blocks[j].Content.ContentBlocks, fmt.Sprintf("%s.%d.content", path, j), refuseImages)
		if err != nil {
			return err
		}
		blocks[j].Content.ContentBlocks = opened
	}
	return nil
}

func openDocuments(blocks []bfanthropic.AnthropicContentBlock, path string, refuseImages bool) ([]bfanthropic.AnthropicContentBlock, error) {
	if !slices.ContainsFunc(blocks, isContentDocument) {
		return blocks, nil
	}
	opened := make([]bfanthropic.AnthropicContentBlock, 0, len(blocks))
	for i := range blocks {
		parts, err := contentDocumentParts(&blocks[i], fmt.Sprintf("%s.%d", path, i), refuseImages)
		if err != nil {
			return nil, err
		}
		if parts == nil {
			opened = append(opened, blocks[i])
			continue
		}
		if blocks[i].CacheControl != nil {
			parts[len(parts)-1].CacheControl = blocks[i].CacheControl
		}
		opened = append(opened, parts...)
	}
	return opened, nil
}

func isContentDocument(block bfanthropic.AnthropicContentBlock) bool {
	source := documentSource(&block)
	return source != nil && (source.Type == "content" || source.Type == "content_block")
}

var errNoDocumentContent = errors.New("the document has no content")

// contentDocumentParts are the blocks a content document stands for, nil for
// any other block. Anthropic allows only text and image blocks in it.
func contentDocumentParts(block *bfanthropic.AnthropicContentBlock, path string, refuseImages bool) ([]bfanthropic.AnthropicContentBlock, error) {
	if !isContentDocument(*block) {
		return nil, nil
	}
	source := documentSource(block)
	var content bfanthropic.AnthropicContent
	if len(source.Content) == 0 {
		return nil, fmt.Errorf("%s: %w", path, errNoDocumentContent)
	}
	if err := content.UnmarshalJSON(source.Content); err != nil {
		return nil, fmt.Errorf("%s: the document's content could not be read", path)
	}
	if content.ContentStr != nil {
		if *content.ContentStr == "" {
			return nil, fmt.Errorf("%s: %w", path, errNoDocumentContent)
		}
		return []bfanthropic.AnthropicContentBlock{anthropicText(*content.ContentStr, nil)}, nil
	}
	if len(content.ContentBlocks) == 0 {
		return nil, fmt.Errorf("%s: %w", path, errNoDocumentContent)
	}
	if err := checkDocumentBlocks(content.ContentBlocks, path, refuseImages); err != nil {
		return nil, err
	}
	return content.ContentBlocks, nil
}

func checkDocumentBlocks(blocks []bfanthropic.AnthropicContentBlock, path string, refuseImages bool) error {
	for k := range blocks {
		at := fmt.Sprintf("%s.source.content.%d", path, k)
		switch kind := blocks[k].Type; {
		case kind == bfanthropic.AnthropicContentBlockTypeText && aws.ToString(blocks[k].Text) == "":
			return fmt.Errorf("%s: the text block has no text", at)
		case kind == bfanthropic.AnthropicContentBlockTypeText:
		case kind == bfanthropic.AnthropicContentBlockTypeImage && refuseImages:
			return fmt.Errorf("%s: an image inside a document in a tool result cannot be passed on to this model; send the image in a user message", at)
		case kind == bfanthropic.AnthropicContentBlockTypeImage && !hasImageData(&blocks[k]):
			return fmt.Errorf("%s: the image has no data or URL", at)
		case kind == bfanthropic.AnthropicContentBlockTypeImage:
		default:
			return fmt.Errorf("%s: a document's content holds only text and image blocks, not %q", at, kind)
		}
	}
	return nil
}

func hasImageData(block *bfanthropic.AnthropicContentBlock) bool {
	if block.Source == nil || block.Source.SourceObj == nil {
		return false
	}
	return aws.ToString(block.Source.SourceObj.Data) != "" || aws.ToString(block.Source.SourceObj.URL) != ""
}
