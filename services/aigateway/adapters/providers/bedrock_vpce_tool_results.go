package providers

import (
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"
	bfschemas "github.com/maximhq/bifrost/core/schemas"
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
	case isNovaMicro(name):
		return toolMedia{}
	case bfschemas.IsNovaModel(name):
		return toolMedia{images: mediaInResult, documents: mediaAfterResults}
	case bedrockMantleModel(name) && !strings.Contains(name, "gpt-oss"):
		return toolMedia{images: mediaAfterResults}
	default:
		return toolMedia{}
	}
}

// bifrostToolMedia is the same for a call bifrost converts. That conversion
// loses a document inside a tool result, so documents follow the results. It
// sends images to every model, and one that refuses them is asked again without.
func bifrostToolMedia(requested, resolved string) toolMedia {
	media := converseModelFor(requested, resolved).toolMedia
	if media.documents == mediaInResult {
		media.documents = mediaAfterResults
	}
	if !isNovaMicro(requested) && !isNovaMicro(resolved) {
		media.images = mediaInResult
	}
	return media
}

// isNovaMicro names the one Nova model that reads text only.
func isNovaMicro(name string) bool { return strings.Contains(name, "nova-micro") }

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
// attachments lifted out of it. A marked result is followed by a cache point.
func toolResultBlocks(m bfschemas.ChatMessage, attached *attachments, cache converseCache) (result, lifted []brtypes.ContentBlock) {
	id := toolCallID(m)
	call := attached.toolCall(id)
	content, point := toolResultContent(m.Content, call, cache)
	if len(content) == 0 && id == "" {
		return nil, nil
	}
	if len(content) == 0 {
		content = []brtypes.ToolResultContentBlock{conversePart{}.toolResultBlock()}
	}
	result = []brtypes.ContentBlock{&brtypes.ContentBlockMemberToolResult{
		Value: brtypes.ToolResultBlock{ToolUseId: aws.String(id), Content: content},
	}}
	if point != nil && !cache.textOnly {
		result = append(result, &brtypes.ContentBlockMemberCachePoint{Value: *point})
	}
	for _, part := range call.lifted {
		lifted = append(lifted, part.contentBlock())
	}
	return result, lifted
}

// toolResultContent is what stays in the tool result, and the last cache
// marker on its texts. Empty texts are skipped.
func toolResultContent(message *bfschemas.ChatMessageContent, call *toolCall, cache converseCache) (content []brtypes.ToolResultContentBlock, point *brtypes.CachePointBlock) {
	if message == nil {
		return nil, nil
	}
	if text := aws.ToString(message.ContentStr); text != "" {
		content = append(content, conversePart{text: text}.toolResultBlock())
	}
	for i := range message.ContentBlocks {
		block := &message.ContentBlocks[i]
		if !isTextPart(block) {
			content = append(content, call.read(block).toolResultBlock())
			continue
		}
		if text := aws.ToString(block.Text); text != "" {
			content = append(content, conversePart{text: text}.toolResultBlock())
		}
		if marked := bedrockCachePoint(block.CacheControl, cache); marked != nil {
			point = marked
		}
	}
	return content, point
}

func toolCallID(m bfschemas.ChatMessage) string {
	if m.ChatToolMessage == nil {
		return ""
	}
	return aws.ToString(m.ToolCallID)
}
