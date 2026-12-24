package providers

import (
	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/tidwall/gjson"
)

// Converse has no tool_choice "none". Removing the tools says the same, until the
// conversation holds tool calls: Bedrock then wants the tools declared, and
// bifrost declares them again. Claude and the OpenAI models take their own
// "none" beside the tools, as an additional model request field.

// bedrockFieldPaths is where bifrost reads additional model request fields.
const bedrockFieldPaths = "additionalModelRequestFieldPaths"

// bedrockNoneChoice is the model's own form of "none", nil when it has none.
func bedrockNoneChoice(model string) any {
	switch {
	case bfschemas.IsAnthropicModel(model):
		return map[string]any{"type": "none"}
	case bedrockMantleModel(model):
		return "none"
	default:
		return nil
	}
}

// withBedrockToolChoice adds a model's own tool choice to a request's extra
// parameters, for both Bedrock lanes to send.
func withBedrockToolChoice(extra map[string]any, choice any) map[string]any {
	if extra == nil {
		extra = map[string]any{}
	}
	fields, ok := bfschemas.SafeExtractOrderedMap(extra[bedrockFieldPaths])
	if !ok || fields == nil {
		fields = bfschemas.NewOrderedMap()
	}
	fields.Set("tool_choice", choice)
	extra[bedrockFieldPaths] = fields
	return extra
}

// withoutBedrockToolChoice takes back the choice withBedrockToolChoice added.
func withoutBedrockToolChoice(extra map[string]any) {
	fields, ok := bfschemas.SafeExtractOrderedMap(extra[bedrockFieldPaths])
	if !ok || fields == nil {
		return
	}
	fields.Delete("tool_choice")
	if fields.Len() == 0 {
		delete(extra, bedrockFieldPaths)
		return
	}
	extra[bedrockFieldPaths] = fields
}

// bedrockToolChoiceField reads the choice withBedrockToolChoice added.
func bedrockToolChoiceField(extra map[string]any) (any, bool) {
	fields, ok := bfschemas.SafeExtractOrderedMap(extra[bedrockFieldPaths])
	if !ok || fields == nil {
		return nil, false
	}
	return fields.Get("tool_choice")
}

// holdsToolCalls reports whether a chat or Responses body has a tool call or a
// tool result in its conversation.
func holdsToolCalls(body []byte) bool {
	found := false
	look := func(_, turn gjson.Result) bool {
		kind := turn.Get("type").String()
		found = turn.Get("role").String() == "tool" || turn.Get("tool_calls.0").Exists() ||
			kind == "function_call" || kind == "function_call_output"
		return !found
	}
	for _, path := range []string{"messages", "input"} {
		if turns := gjson.GetBytes(body, path); turns.IsArray() && !found {
			turns.ForEach(look)
		}
	}
	return found
}
