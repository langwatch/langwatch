package providers

import (
	"context"
	"fmt"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/pkg/clog"
)

// converseModel is what a model takes on the Converse lane.
type converseModel struct {
	cache     converseCache
	toolMedia toolMedia
}

// toolMedia is where a model takes what a tool result carries besides text.
type toolMedia struct{ images, documents mediaPlace }

type mediaPlace int

const (
	// mediaLeftOut: nowhere, so the tool result says what is missing.
	mediaLeftOut mediaPlace = iota
	// mediaInResult: in the tool result itself.
	mediaInResult
	// mediaAfterResults: only from the user, so it follows the tool results in
	// the same turn.
	mediaAfterResults
)

// converseModelFor reads what a model takes from the id it dispatches as. A
// deployment map can turn the model into an application inference profile or
// provisioned model ARN, which names no model, so only then the requested name
// decides. A foundation-model or system inference profile ARN names its model.
func converseModelFor(requested, resolved string) converseModel {
	name := resolved
	if isOpaqueBedrockARN(resolved) {
		name = requested
	}
	return converseModel{cache: converseCacheOf(name), toolMedia: toolMediaOf(name)}
}

func toolMediaOf(name string) toolMedia {
	switch {
	case bfschemas.IsAnthropicModel(name):
		return toolMedia{images: mediaInResult, documents: mediaInResult}
	case bfschemas.IsNovaModel(name):
		return toolMedia{images: mediaInResult, documents: mediaAfterResults}
	case bedrockMantleModel(name) && !strings.Contains(name, "gpt-oss"):
		return toolMedia{images: mediaAfterResults}
	default:
		return toolMedia{}
	}
}

func (m toolMedia) placeOf(block *bfschemas.ChatContentBlock) mediaPlace {
	switch block.Type {
	case bfschemas.ChatContentBlockTypeImage:
		return m.images
	case bfschemas.ChatContentBlockTypeFile:
		return m.documents
	default:
		return mediaLeftOut
	}
}

// toolResultBlocks maps a tool message to its Converse tool result, and to the
// attachments lifted out of it. A part the model cannot take never fails the call:
// the agent cannot change what its tool returned, so the result says what was
// left out. A marked result is followed by a cache point.
func toolResultBlocks(ctx context.Context, m bfschemas.ChatMessage, model converseModel) (result, lifted []brtypes.ContentBlock) {
	var id string
	if m.ChatToolMessage != nil {
		id = aws.ToString(m.ToolCallID)
	}
	parts := toolResultParts{ctx: ctx, id: id, media: model.toolMedia}
	if m.Content != nil {
		parts.read(m.Content, model.cache)
	}
	if len(parts.content) == 0 && id == "" {
		return nil, nil
	}
	if len(parts.content) == 0 {
		parts.content = []brtypes.ToolResultContentBlock{&brtypes.ToolResultContentBlockMemberText{Value: ""}}
	}
	result = []brtypes.ContentBlock{&brtypes.ContentBlockMemberToolResult{
		Value: brtypes.ToolResultBlock{ToolUseId: aws.String(id), Content: parts.content},
	}}
	if parts.point != nil {
		result = append(result, &brtypes.ContentBlockMemberCachePoint{Value: *parts.point})
	}
	return result, parts.lifted
}

// toolResultParts collects one tool result as its parts are read.
type toolResultParts struct {
	ctx      context.Context
	id       string
	media    toolMedia
	content  []brtypes.ToolResultContentBlock
	lifted   []brtypes.ContentBlock
	attached int
	point    *brtypes.CachePointBlock
}

func (p *toolResultParts) read(content *bfschemas.ChatMessageContent, cache converseCache) {
	p.addText(aws.ToString(content.ContentStr))
	for i := range content.ContentBlocks {
		p.add(&content.ContentBlocks[i])
		if marked := bedrockCachePoint(content.ContentBlocks[i].CacheControl, cache); marked != nil {
			p.point = marked
		}
	}
}

func (p *toolResultParts) addText(text string) {
	if text != "" {
		p.content = append(p.content, &brtypes.ToolResultContentBlockMemberText{Value: text})
	}
}

func (p *toolResultParts) add(block *bfschemas.ChatContentBlock) {
	if isTextPart(block) {
		p.addText(aws.ToString(block.Text))
		return
	}
	place := p.media.placeOf(block)
	if place == mediaLeftOut {
		p.addText(leftOutOfToolResult(p.ctx, string(block.Type), nil))
		return
	}
	part, err := conversePartOf(p.ctx, block)
	switch {
	case err != nil:
		p.addText(leftOutOfToolResult(p.ctx, string(block.Type), err))
	case place == mediaInResult:
		p.content = append(p.content, part.toolResultBlock())
	default:
		p.lift(part)
	}
}

// lift moves an attachment after the tool results. Both places carry the same
// name, so it stays with its call when a turn answers several.
func (p *toolResultParts) lift(part conversePart) {
	p.attached++
	kind := "Image"
	if part.document != nil {
		kind = "File"
	}
	name := fmt.Sprintf("%s %d from the result of tool call %s", kind, p.attached, p.id)
	p.addText("[" + name + " is attached after the tool results.]")
	p.lifted = append(p.lifted, &brtypes.ContentBlockMemberText{Value: name + ":"}, part.contentBlock())
}

// leftOutOfToolResult logs an attachment that does not reach the model and
// words it for the model, so it never answers as if nothing was returned.
func leftOutOfToolResult(ctx context.Context, partType string, reason error) string {
	clog.Get(ctx).Warn("tool_result_attachment_left_out", zap.String("part_type", partType), zap.Bool("unreadable", reason != nil))
	kind := "an attachment"
	switch partType {
	case string(bfschemas.ChatContentBlockTypeImage):
		kind = "an image"
	case string(bfschemas.ChatContentBlockTypeFile), "document":
		kind = "a file"
	}
	return "[The tool also returned " + kind + " that this model cannot read, so it is missing here. Calling the tool again will not help.]"
}
