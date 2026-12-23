package providers

import (
	"slices"
	"strings"

	bfschemas "github.com/maximhq/bifrost/core/schemas"

	brtypes "github.com/aws/aws-sdk-go-v2/service/bedrockruntime/types"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// textPart is one text fragment of a chat message and the cache marker the
// caller put on it, if any. tool marks a fragment of a tool result.
type textPart struct {
	text  string
	cache *bfschemas.CacheControl
	tool  bool
}

// messageTextParts returns the non-empty text fragments of a message content
// in order: the ContentStr scalar, or each text block with its marker.
func messageTextParts(m bfschemas.ChatMessage) []textPart {
	if m.Content == nil {
		return nil
	}
	if m.Content.ContentStr != nil {
		if *m.Content.ContentStr == "" {
			return nil
		}
		return []textPart{{text: *m.Content.ContentStr}}
	}
	var out []textPart
	for _, b := range m.Content.ContentBlocks {
		if b.Type == bfschemas.ChatContentBlockTypeText && b.Text != nil && *b.Text != "" {
			out = append(out, textPart{text: *b.Text, cache: b.CacheControl})
		}
	}
	return out
}

// converseCache is what a model takes back on the Converse lane: cache points at
// all (Bedrock refuses them on models without prompt caching, such as gpt-oss,
// Llama or Mistral), an hour-long TTL on them, whether only after text (Nova
// refuses one after an attachment or a result), and Claude's signed reasoning.
type converseCache struct {
	points          bool
	hour            bool
	textOnly        bool
	signedReasoning bool
}

// converseCacheOf reads the cache a model takes from the name it goes by.
func converseCacheOf(name string) converseCache {
	return converseCache{
		points:          bfschemas.BedrockModelSupportsCachePoints(name),
		hour:            bedrockModelTakesHourCache(name),
		textOnly:        bfschemas.IsNovaModel(name),
		signedReasoning: bfschemas.IsAnthropicModel(name),
	}
}

func isOpaqueBedrockARN(id string) bool {
	if !strings.HasPrefix(id, "arn:") {
		return false
	}
	resource := id[strings.LastIndex(id, ":")+1:]
	return strings.HasPrefix(resource, "application-inference-profile/") ||
		strings.HasPrefix(resource, "provisioned-model/")
}

// bedrockCachePoint maps a cache marker onto a Converse cache point, with the
// hour-long TTL when asked for and the model accepts it. Nil when there is no
// marker or the model takes no cache points.
func bedrockCachePoint(cache *bfschemas.CacheControl, policy converseCache) *brtypes.CachePointBlock {
	if cache == nil || !policy.points {
		return nil
	}
	point := &brtypes.CachePointBlock{Type: brtypes.CachePointTypeDefault}
	if policy.hour && cache.TTL != nil && *cache.TTL == hourCacheTTL {
		point.Ttl = brtypes.CacheTTLOneHour
	}
	return point
}

// markerOn is the cache marker of an attachment, nil when the model refuses one
// there.
func (c converseCache) markerOn(part conversePart, marker *bfschemas.CacheControl) *bfschemas.CacheControl {
	if c.textOnly && (part.image != nil || part.document != nil) {
		return nil
	}
	return marker
}

// textContentBlocks maps a message's text onto Converse content blocks, each
// marked fragment followed by its cache point.
func textContentBlocks(m bfschemas.ChatMessage, policy converseCache) []brtypes.ContentBlock {
	var blocks []brtypes.ContentBlock
	for _, part := range messageTextParts(m) {
		blocks = append(blocks, &brtypes.ContentBlockMemberText{Value: part.text})
		if point := bedrockCachePoint(part.cache, policy); point != nil {
			blocks = append(blocks, &brtypes.ContentBlockMemberCachePoint{Value: *point})
		}
	}
	return blocks
}

// systemContentBlocks maps a system message's text onto Converse system
// blocks, each marked fragment followed by its cache point.
func systemContentBlocks(m bfschemas.ChatMessage, policy converseCache) []brtypes.SystemContentBlock {
	var blocks []brtypes.SystemContentBlock
	for _, part := range messageTextParts(m) {
		blocks = append(blocks, &brtypes.SystemContentBlockMemberText{Value: part.text})
		if point := bedrockCachePoint(part.cache, policy); point != nil {
			blocks = append(blocks, &brtypes.SystemContentBlockMemberCachePoint{Value: *point})
		}
	}
	return blocks
}

// restoreResponsesCacheControl puts the cache markers of a Responses request
// back on the chat request built from it: bifrost's ToChatRequest drops them
// from content blocks and tools. Blocks are matched by their text in order,
// tools by name. Tool outputs take part in the order so a tool result only
// matches a tool output, never a later user block of the same text.
func restoreResponsesCacheControl(from *bfschemas.BifrostResponsesRequest, to *bfschemas.BifrostChatRequest) {
	restoreToolCacheControl(from.Params, to.Params)
	parts := responsesTextParts(from.Input)
	if !slices.ContainsFunc(parts, func(p textPart) bool { return p.cache != nil }) {
		return
	}
	cursor := &partCursor{parts: parts}
	for i := range to.Input {
		if cursor.next >= len(parts) {
			return
		}
		if content := to.Input[i].Content; content != nil {
			cursor.restoreContent(content, to.Input[i].Role == bfschemas.ChatMessageRoleTool)
		}
	}
}

// partCursor walks the Responses text fragments in order while the chat
// blocks built from them are matched.
type partCursor struct {
	parts []textPart
	next  int
}

// restoreContent matches one chat message's text blocks, string content
// turned into one block first.
func (c *partCursor) restoreContent(content *bfschemas.ChatMessageContent, tool bool) {
	if content.ContentStr != nil && *content.ContentStr != "" {
		content.ContentBlocks = []bfschemas.ChatContentBlock{{Type: bfschemas.ChatContentBlockTypeText, Text: content.ContentStr}}
		content.ContentStr = nil
	}
	for j := range content.ContentBlocks {
		c.restoreBlock(&content.ContentBlocks[j], tool)
	}
}

// restoreBlock matches one chat block against the fragments of the same kind
// (tool result or not) from the cursor on, and moves past the match.
func (c *partCursor) restoreBlock(block *bfschemas.ChatContentBlock, tool bool) {
	if block.Text == nil || *block.Text == "" {
		return
	}
	for k := c.next; k < len(c.parts); k++ {
		if c.parts[k].tool == tool && c.parts[k].text == *block.Text {
			if block.CacheControl == nil {
				block.CacheControl = c.parts[k].cache
			}
			c.next = k + 1
			return
		}
	}
}

// responsesTextParts lists the text fragments of a Responses input in order,
// tool outputs included.
func responsesTextParts(input []bfschemas.ResponsesMessage) []textPart {
	var out []textPart
	for i := range input {
		out = append(out, responsesContentParts(input[i].Content)...)
		out = append(out, responsesToolOutputParts(input[i])...)
	}
	return out
}

// responsesToolOutputParts lists the text fragments of a tool output item,
// each carrying the item's own marker.
func responsesToolOutputParts(item bfschemas.ResponsesMessage) []textPart {
	if item.ResponsesToolMessage == nil || item.Output == nil {
		return nil
	}
	if s := item.Output.ResponsesToolCallOutputStr; s != nil {
		return []textPart{{text: *s, cache: item.CacheControl, tool: true}}
	}
	var out []textPart
	for _, b := range item.Output.ResponsesFunctionToolCallOutputBlocks {
		if b.Text != nil && *b.Text != "" {
			out = append(out, textPart{text: *b.Text, cache: b.CacheControl, tool: true})
		}
	}
	// A marker on the item ends the output: its last fragment takes it unless it has its own.
	if last := len(out) - 1; last >= 0 && out[last].cache == nil {
		out[last].cache = item.CacheControl
	}
	return out
}

// responsesContentParts lists the text fragments of one Responses message.
func responsesContentParts(content *bfschemas.ResponsesMessageContent) []textPart {
	if content == nil {
		return nil
	}
	if content.ContentStr != nil {
		return []textPart{{text: *content.ContentStr}}
	}
	var out []textPart
	for _, b := range content.ContentBlocks {
		if b.Text != nil && *b.Text != "" {
			out = append(out, textPart{text: *b.Text, cache: b.CacheControl})
		}
	}
	return out
}

// restoreToolCacheControl copies each Responses tool's marker onto the chat
// tool of the same name.
func restoreToolCacheControl(from *bfschemas.ResponsesParameters, to *bfschemas.ChatParameters) {
	if from == nil || to == nil {
		return
	}
	byName := map[string]*bfschemas.CacheControl{}
	for i := range from.Tools {
		if tool := &from.Tools[i]; tool.Name != nil && tool.CacheControl != nil {
			byName[*tool.Name] = tool.CacheControl
		}
	}
	for i := range to.Tools {
		if fn := to.Tools[i].Function; fn != nil && to.Tools[i].CacheControl == nil {
			to.Tools[i].CacheControl = byName[fn.Name]
		}
	}
}

// bedrockCacheTokens reads the cache counts off a Converse usage block: tokens
// read, tokens written, and the written tokens that bought an hour.
func bedrockCacheTokens(usage *brtypes.TokenUsage) (read, write, hourWrite int) {
	for _, detail := range usage.CacheDetails {
		if detail.Ttl == brtypes.CacheTTLOneHour {
			hourWrite += int32Value(detail.InputTokens)
		}
	}
	return int32Value(usage.CacheReadInputTokens), int32Value(usage.CacheWriteInputTokens), hourWrite
}

// bedrockUsage maps Converse usage onto the gateway's usage. Converse leaves
// cached tokens out of inputTokens; the gateway's prompt count includes them,
// as on the bifrost lane.
func bedrockUsage(usage *brtypes.TokenUsage) domain.Usage {
	if usage == nil {
		return domain.Usage{}
	}
	read, write, hourWrite := bedrockCacheTokens(usage)
	return domain.Usage{
		PromptTokens:          int32Value(usage.InputTokens) + read + write,
		CompletionTokens:      int32Value(usage.OutputTokens),
		TotalTokens:           int32Value(usage.TotalTokens),
		CacheReadTokens:       read,
		CacheCreationTokens:   write,
		CacheCreation1hTokens: hourWrite,
	}.ReconcileCacheWrites()
}

// bedrockLLMUsage maps Converse usage onto the Bifrost response usage block,
// in the shape bifrost's own Bedrock converter produces.
func bedrockLLMUsage(usage *brtypes.TokenUsage) *bfschemas.BifrostLLMUsage {
	if usage == nil {
		return nil
	}
	read, write, hourWrite := bedrockCacheTokens(usage)
	out := &bfschemas.BifrostLLMUsage{
		PromptTokens:     int32Value(usage.InputTokens) + read + write,
		CompletionTokens: int32Value(usage.OutputTokens),
		TotalTokens:      int32Value(usage.TotalTokens),
	}
	if read == 0 && write == 0 {
		return out
	}
	out.PromptTokensDetails = &bfschemas.ChatPromptTokensDetails{CachedReadTokens: read, CachedWriteTokens: write}
	if hourWrite > 0 {
		out.PromptTokensDetails.CachedWriteTokenDetails = &bfschemas.ChatCachedWriteTokenDetails{
			CachedWriteTokens5m: max(write-hourWrite, 0),
			CachedWriteTokens1h: hourWrite,
		}
	}
	return out
}

// usagePtr packs a gateway usage back into the Converse usage shape so the
// streaming usage chunk reuses the same conversion as the non-streaming path.
func usagePtr(u domain.Usage) *brtypes.TokenUsage {
	out := &brtypes.TokenUsage{
		InputTokens:           int32Ptr(u.PromptTokens - u.CacheReadTokens - u.CacheCreationTokens),
		OutputTokens:          int32Ptr(u.CompletionTokens),
		TotalTokens:           int32Ptr(u.TotalTokens),
		CacheReadInputTokens:  int32Ptr(u.CacheReadTokens),
		CacheWriteInputTokens: int32Ptr(u.CacheCreationTokens),
	}
	if u.CacheCreation1hTokens > 0 {
		out.CacheDetails = []brtypes.CacheDetail{{InputTokens: int32Ptr(u.CacheCreation1hTokens), Ttl: brtypes.CacheTTLOneHour}}
	}
	return out
}
