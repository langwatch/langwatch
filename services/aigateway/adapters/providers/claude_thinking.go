package providers

import (
	"cmp"
	"maps"
	"slices"

	bfanthropic "github.com/maximhq/bifrost/core/providers/anthropic"
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/claudemodel"
)

// Claude 5 models refuse the thinking budget bifrost gives any Claude it does not
// know, so the gateway writes their thinking itself, in the form of
// https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-adaptive-thinking.html

// claude5Thinking is the thinking a request asks of a Claude 5 model, as the
// provider's own fields. Without an effort the model uses its default.
func claude5Thinking(model string, effort *string, display string) map[string]any {
	level := stringOf(effort)
	if level == "none" {
		return map[string]any{"thinking": map[string]any{"type": cmp.Or(claudemodel.ThinkingOff(model), "disabled")}}
	}
	fields := map[string]any{"thinking": map[string]any{"type": "adaptive", "display": display}}
	if level != "" {
		fields["output_config"] = map[string]any{"effort": bfanthropic.MapBifrostEffortToAnthropic(level)}
	}
	return fields
}

// settleChatThinking writes the thinking of a chat request for the model the
// provider runs. On Bedrock the fields replace what bifrost makes of the
// smallest budget, which stays only to keep its schema tool unforced.
func settleChatThinking(bfCtx *bfschemas.BifrostContext, req *bfschemas.BifrostChatRequest, model string) {
	p := req.Params
	if p == nil || p.Reasoning == nil || !claudemodel.IsClaude5(model) {
		return
	}
	fields := claude5Thinking(model, p.Reasoning.Effort, cmp.Or(stringOf(p.Reasoning.Display), "summarized"))
	if req.Provider == bfschemas.Bedrock {
		p.ExtraParams = withBedrockFields(p.ExtraParams, fields)
		if thinks(p.Reasoning.Effort, p.Reasoning.MaxTokens) {
			p.Reasoning = &bfschemas.ChatReasoning{MaxTokens: bfschemas.Ptr(anthropicMinimumThinkingBudget)}
		}
		return
	}
	extra := maps.Clone(p.ExtraParams)
	for _, key := range chatExtensionKeys {
		delete(extra, key)
	}
	p.ExtraParams, p.Reasoning = withAnthropicFields(bfCtx, extra, fields), nil
}

// settleResponsesThinking is settleChatThinking for a Responses request.
func settleResponsesThinking(bfCtx *bfschemas.BifrostContext, req *bfschemas.BifrostResponsesRequest, model string) {
	p := req.Params
	if p == nil || p.Reasoning == nil || !claudemodel.IsClaude5(model) {
		return
	}
	display := "summarized"
	if stringOf(p.Reasoning.Summary) == "none" {
		display = "omitted"
	}
	fields := claude5Thinking(model, p.Reasoning.Effort, display)
	if req.Provider == bfschemas.Bedrock {
		p.ExtraParams = withBedrockFields(p.ExtraParams, fields)
		if thinks(p.Reasoning.Effort, p.Reasoning.MaxTokens) {
			p.Reasoning = &bfschemas.ResponsesParametersReasoning{MaxTokens: bfschemas.Ptr(anthropicMinimumThinkingBudget)}
		}
		return
	}
	p.ExtraParams, p.Reasoning = withAnthropicFields(bfCtx, maps.Clone(p.ExtraParams), fields), nil
}

// withBedrockFields adds the model's own request fields to a request's extra
// parameters, where bifrost reads them last.
func withBedrockFields(extra map[string]any, own map[string]any) map[string]any {
	if extra == nil {
		extra = map[string]any{}
	}
	fields, ok := bfschemas.SafeExtractOrderedMap(extra[bedrockFieldPaths])
	if !ok || fields == nil {
		fields = bfschemas.NewOrderedMap()
	}
	for _, key := range slices.Sorted(maps.Keys(own)) {
		fields.Set(key, own[key])
	}
	extra[bedrockFieldPaths] = fields
	return extra
}

// withAnthropicFields adds the fields to what bifrost merges into an Anthropic
// body as it is.
func withAnthropicFields(bfCtx *bfschemas.BifrostContext, extra map[string]any, own map[string]any) map[string]any {
	bfCtx.SetValue(bfschemas.BifrostContextKeyPassthroughExtraParams, true)
	if extra == nil {
		extra = map[string]any{}
	}
	maps.Copy(extra, own)
	return extra
}
