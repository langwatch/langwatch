package providers

import (
	bfschemas "github.com/maximhq/bifrost/core/schemas"
)

// Bifrost asks ordinary Bedrock, and Claude on Vertex, for a JSON schema with a
// tool of its own that the model must call. The caller's tool choice then
// competes with it: on Vertex it replaces the forced schema tool, on Bedrock the
// schema tool replaces it. The rules here keep what the caller asked for.

// schemaToolRule is what a request with a schema and a tool choice becomes.
type schemaToolRule int

const (
	schemaToolStays schemaToolRule = iota
	// schemaToolAlone: no tool may be called, so the caller's tools go.
	schemaToolAlone
	// schemaToolOrCall: the model must call a tool or answer in the schema.
	schemaToolOrCall
	// callerToolOnly: the turn must be a tool call, so no text needs the schema.
	callerToolOnly
)

type schemaToolCase struct {
	provider bfschemas.ModelProvider
	model    string
	choice   string
	hasTools bool
	thinking bool
}

// usesSchemaTool reports whether bifrost sends this model's schema as a tool.
func (c schemaToolCase) usesSchemaTool() bool {
	return c.provider == bfschemas.Bedrock || (c.provider == bfschemas.Vertex && bfschemas.IsAnthropicModel(c.model))
}

func (c schemaToolCase) rule() schemaToolRule {
	if !c.usesSchemaTool() {
		return schemaToolStays
	}
	switch c.choice {
	case "none":
		return schemaToolAlone
	case "", "auto":
		// Bedrock always forces the schema tool, and Claude refuses a forced
		// choice while it thinks.
		if c.provider == bfschemas.Vertex && !c.thinking {
			return schemaToolOrCall
		}
		return schemaToolStays
	default:
		// Llama on Bedrock takes no forced tool, so its schema stays.
		if !c.hasTools || bfschemas.IsLlamaModel(c.model) {
			return schemaToolStays
		}
		return callerToolOnly
	}
}

// settleChatSchema applies the rule to a chat request.
func settleChatSchema(req *bfschemas.BifrostChatRequest) error {
	p := req.Params
	if p == nil {
		return nil
	}
	if _, _, ok := jsonSchemaFromResponseFormat(p.ResponseFormat); !ok {
		return nil
	}
	c := schemaToolCase{provider: req.Provider, model: req.Model, choice: chatChoiceMode(p.ToolChoice), hasTools: len(p.Tools) > 0}
	if p.Reasoning != nil {
		c.thinking = thinks(p.Reasoning.Effort, p.Reasoning.MaxTokens)
	}
	switch c.rule() {
	case schemaToolAlone:
		p.ToolChoice, p.Tools = nil, nil
	case schemaToolOrCall:
		p.ToolChoice = &bfschemas.ChatToolChoice{ChatToolChoiceStr: bfschemas.Ptr(string(bfschemas.ChatToolChoiceTypeRequired))}
	case callerToolOnly:
		p.ResponseFormat = nil
	default:
	}
	return c.releaseNone(p.ExtraParams)
}

// settleResponsesSchema applies the rule to a Responses request.
func settleResponsesSchema(req *bfschemas.BifrostResponsesRequest) error {
	p := req.Params
	if p == nil || p.Text == nil || p.Text.Format == nil || p.Text.Format.Type != "json_schema" {
		return nil
	}
	c := schemaToolCase{provider: req.Provider, model: req.Model, choice: responsesChoiceMode(p.ToolChoice), hasTools: len(p.Tools) > 0}
	if p.Reasoning != nil {
		c.thinking = thinks(p.Reasoning.Effort, p.Reasoning.MaxTokens)
	}
	switch c.rule() {
	case schemaToolAlone:
		p.ToolChoice, p.Tools = nil, nil
	case schemaToolOrCall:
		p.ToolChoice = &bfschemas.ResponsesToolChoice{ResponsesToolChoiceStr: bfschemas.Ptr(string(bfschemas.ResponsesToolChoiceTypeRequired))}
	case callerToolOnly:
		p.Text = nil
	default:
	}
	return c.releaseNone(p.ExtraParams)
}

// releaseNone takes back Claude's own "none" on ordinary Bedrock: it would
// forbid the schema tool too, and that tool is forced, so no other can be
// called. While Claude thinks nothing is forced, and the request is refused.
func (c schemaToolCase) releaseNone(extra map[string]any) error {
	if c.provider != bfschemas.Bedrock {
		return nil
	}
	if _, held := bedrockToolChoiceField(extra); !held {
		return nil
	}
	if c.thinking {
		return refusedFunctionally("tool_choice", "bedrock/"+c.model, "with a JSON schema, reasoning and tool calls in the conversation, this model could then call a tool all the same")
	}
	withoutBedrockToolChoice(extra)
	return nil
}

// thinks mirrors when bifrost leaves its schema tool unforced.
func thinks(effort *string, budget *int) bool {
	return budget != nil || (effort != nil && *effort != "none")
}

func chatChoiceMode(choice *bfschemas.ChatToolChoice) string {
	switch {
	case choice == nil:
		return ""
	case choice.ChatToolChoiceStr != nil:
		return *choice.ChatToolChoiceStr
	case choice.ChatToolChoiceStruct != nil:
		return string(choice.ChatToolChoiceStruct.Type)
	default:
		return ""
	}
}

func responsesChoiceMode(choice *bfschemas.ResponsesToolChoice) string {
	switch {
	case choice == nil:
		return ""
	case choice.ResponsesToolChoiceStr != nil:
		return *choice.ResponsesToolChoiceStr
	case choice.ResponsesToolChoiceStruct != nil:
		return string(choice.ResponsesToolChoiceStruct.Type)
	default:
		return ""
	}
}
