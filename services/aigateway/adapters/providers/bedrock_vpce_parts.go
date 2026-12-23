package providers

import (
	"context"
	"fmt"
	"slices"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// conversePart is one message part as Converse takes it. Exactly one field is
// set: a message and a tool result wrap the same three kinds differently.
type conversePart struct {
	text     string
	image    *brtypes.ImageBlock
	document *brtypes.DocumentBlock
}

func (p conversePart) contentBlock() brtypes.ContentBlock {
	switch {
	case p.image != nil:
		return &brtypes.ContentBlockMemberImage{Value: *p.image}
	case p.document != nil:
		return &brtypes.ContentBlockMemberDocument{Value: *p.document}
	default:
		return &brtypes.ContentBlockMemberText{Value: p.text}
	}
}

func (p conversePart) toolResultBlock() brtypes.ToolResultContentBlock {
	switch {
	case p.image != nil:
		return &brtypes.ToolResultContentBlockMemberImage{Value: *p.image}
	case p.document != nil:
		return &brtypes.ToolResultContentBlockMemberDocument{Value: *p.document}
	default:
		return &brtypes.ToolResultContentBlockMemberText{Value: p.text}
	}
}

// userContentBlocks maps a user message onto Converse content blocks in the
// order its parts were sent, each marked part followed by its cache point.
func userContentBlocks(m bfschemas.ChatMessage, attached *attachments, policy converseCache) ([]brtypes.ContentBlock, error) {
	if m.Content == nil {
		return nil, nil
	}
	var blocks []brtypes.ContentBlock
	if text := aws.ToString(m.Content.ContentStr); text != "" {
		blocks = append(blocks, conversePart{text: text}.contentBlock())
	}
	for i := range m.Content.ContentBlocks {
		block := &m.Content.ContentBlocks[i]
		if isTextPart(block) && aws.ToString(block.Text) == "" {
			continue
		}
		part, err := attached.inUserMessage(block)
		if err != nil {
			return nil, err
		}
		blocks = append(blocks, part.contentBlock())
		if point := bedrockCachePoint(policy.markerOn(part, block.CacheControl), policy); point != nil {
			blocks = append(blocks, &brtypes.ContentBlockMemberCachePoint{Value: *point})
		}
	}
	return blocks, nil
}

// textForDocuments adds a line to each user message that has a document and no
// text of its own, which Bedrock refuses.
func textForDocuments(messages []brtypes.Message) {
	for i := range messages {
		first := slices.IndexFunc(messages[i].Content, isBlock[*brtypes.ContentBlockMemberDocument])
		if first >= 0 && !slices.ContainsFunc(messages[i].Content, isBlock[*brtypes.ContentBlockMemberText]) {
			messages[i].Content = slices.Insert(messages[i].Content, first, conversePart{text: attachedFileLine}.contentBlock())
		}
	}
}

func isBlock[T brtypes.ContentBlock](block brtypes.ContentBlock) bool {
	_, ok := block.(T)
	return ok
}

func conversePartOf(ctx context.Context, block *bfschemas.ChatContentBlock) (conversePart, error) {
	switch {
	case isTextPart(block):
		return conversePart{text: aws.ToString(block.Text)}, nil
	case block.Type == bfschemas.ChatContentBlockTypeImage && block.ImageURLStruct != nil:
		image, err := converseImage(ctx, block.ImageURLStruct.URL)
		if err != nil {
			return conversePart{}, fmt.Errorf("image could not be read: %w", err)
		}
		return conversePart{image: image}, nil
	case block.Type == bfschemas.ChatContentBlockTypeFile && block.File != nil:
		document, err := converseDocument(ctx, block.File)
		if err != nil {
			return conversePart{}, fmt.Errorf("file could not be read: %w", err)
		}
		return conversePart{document: document}, nil
	default:
		return conversePart{}, fmt.Errorf("a %q message part cannot be sent to this Bedrock model, send text, images or files", block.Type)
	}
}

// isTextPart includes the typeless block that only marks a cache point.
func isTextPart(block *bfschemas.ChatContentBlock) bool {
	return block.Type == bfschemas.ChatContentBlockTypeText || block.Type == ""
}
