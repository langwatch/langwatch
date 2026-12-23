package providers

import (
	"context"
	"fmt"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/aigateway/domain"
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
func userContentBlocks(ctx context.Context, m bfschemas.ChatMessage, policy converseCache) ([]brtypes.ContentBlock, error) {
	var blocks []brtypes.ContentBlock
	err := eachConversePart(ctx, m, func(part conversePart, cache *bfschemas.CacheControl) {
		blocks = append(blocks, part.contentBlock())
		if point := bedrockCachePoint(cache, policy); point != nil {
			blocks = append(blocks, &brtypes.ContentBlockMemberCachePoint{Value: *point})
		}
	})
	return blocks, err
}

// eachConversePart visits the parts of a message in order, skipping empty
// texts. A part that cannot be sent is a bad request: an answer to a message
// with a part missing reads like an answer to the whole message.
func eachConversePart(ctx context.Context, m bfschemas.ChatMessage, visit func(conversePart, *bfschemas.CacheControl)) error {
	if m.Content == nil {
		return nil
	}
	if text := aws.ToString(m.Content.ContentStr); text != "" {
		visit(conversePart{text: text}, nil)
	}
	for i := range m.Content.ContentBlocks {
		block := &m.Content.ContentBlocks[i]
		if isTextPart(block) && aws.ToString(block.Text) == "" {
			continue
		}
		part, err := conversePartOf(ctx, block)
		if err != nil {
			return herr.New(ctx, domain.ErrBadRequest, herr.M{"message": err.Error()})
		}
		visit(part, block.CacheControl)
	}
	return nil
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

// refuseAttachments rejects a system or assistant message that carries more
// than text, which is all Converse takes there.
func refuseAttachments(ctx context.Context, m bfschemas.ChatMessage) error {
	if m.Content == nil {
		return nil
	}
	for i := range m.Content.ContentBlocks {
		block := &m.Content.ContentBlocks[i]
		if isTextPart(block) || block.Type == bfschemas.ChatContentBlockTypeRefusal {
			continue
		}
		return herr.New(ctx, domain.ErrBadRequest, herr.M{
			"message": fmt.Sprintf("a %q part cannot be sent to this Bedrock model in a message with the role %q, send it in a user message", block.Type, m.Role),
		})
	}
	return nil
}

// isTextPart includes the typeless block that only marks a cache point.
func isTextPart(block *bfschemas.ChatContentBlock) bool {
	return block.Type == bfschemas.ChatContentBlockTypeText || block.Type == ""
}
