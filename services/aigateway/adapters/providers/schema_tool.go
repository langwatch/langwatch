package providers

import (
	bfschemas "github.com/maximhq/bifrost/core/schemas"

	"github.com/langwatch/langwatch/pkg/claudemodel"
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
		// Bedrock always forces the schema tool.
		if c.provider == bfschemas.Vertex && !c.unforcedOnVertex() {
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

// onlyAsked reports a model that refuses any forced tool, such as Opus 5.5, so
// the gateway asks it to call the schema tool.
func (c schemaToolCase) onlyAsked() bool {
	return c.usesSchemaTool() && claudemodel.RefusesForcedTools(c.model)
}

// unforcedOnVertex reports a schema tool that Vertex may not force: Claude also
// refuses a forced tool while it thinks. On Bedrock bifrost decides that itself.
func (c schemaToolCase) unforcedOnVertex() bool {
	return c.provider == bfschemas.Vertex && (c.thinking || claudemodel.RefusesForcedTools(c.model))
}

// readBack reports a schema tool the gateway sends and reads itself. Bifrost
// loses the JSON of Claude thinking on Bedrock when words stand beside it, and
// on Vertex it would force the tool on a Claude 5 model that thinks.
func (c schemaToolCase) readBack() bool {
	if c.onlyAsked() {
		return true
	}
	return c.thinking && ((c.provider == bfschemas.Bedrock && bfschemas.IsAnthropicModel(c.model)) ||
		(c.provider == bfschemas.Vertex && claudemodel.IsClaude5(c.model)))
}

// told reports a model that is also told to answer with the tool. An older
// Claude that thinks gets the request bifrost always made for it.
func (c schemaToolCase) told() bool {
	return c.onlyAsked() || claudemodel.IsClaude5(c.model)
}

// settleChatSchema applies the rule to a chat request for the model the
// provider runs, which a deployment name may stand for. It returns the schema
// tool the model was asked to call, to be read back out of the answer.
func settleChatSchema(req *bfschemas.BifrostChatRequest, model string) (askedTool, error) {
	p := req.Params
	if p == nil {
		return "", nil
	}
	if _, _, ok := jsonSchemaFromResponseFormat(p.ResponseFormat); !ok {
		return "", nil
	}
	c := schemaToolCase{provider: req.Provider, model: model, choice: chatChoiceMode(p.ToolChoice), hasTools: len(p.Tools) > 0}
	if p.Reasoning != nil {
		c.thinking = thinks(p.Reasoning.Effort, p.Reasoning.MaxTokens)
	}
	switch c.releaseNone(p.ExtraParams).rule() {
	case schemaToolAlone:
		p.ToolChoice, p.Tools = nil, nil
		if c.unforcedOnVertex() {
			p.ToolChoice = &bfschemas.ChatToolChoice{ChatToolChoiceStr: bfschemas.Ptr(string(bfschemas.ChatToolChoiceTypeAuto))}
		}
	case schemaToolOrCall:
		p.ToolChoice = &bfschemas.ChatToolChoice{ChatToolChoiceStr: bfschemas.Ptr(string(bfschemas.ChatToolChoiceTypeRequired))}
	case callerToolOnly:
		p.ResponseFormat = nil
		return "", nil
	default:
	}
	if !c.readBack() {
		return "", nil
	}
	return askForChatSchema(req, c.told())
}

// settleResponsesSchema applies the rule to a Responses request.
func settleResponsesSchema(req *bfschemas.BifrostResponsesRequest, model string) (askedTool, error) {
	p := req.Params
	if !asksForSchema(p) {
		return "", nil
	}
	c := schemaToolCase{provider: req.Provider, model: model, choice: responsesChoiceMode(p.ToolChoice), hasTools: len(p.Tools) > 0}
	if p.Reasoning != nil {
		c.thinking = thinks(p.Reasoning.Effort, p.Reasoning.MaxTokens)
	}
	switch c.releaseNone(p.ExtraParams).rule() {
	case schemaToolAlone:
		p.ToolChoice, p.Tools = nil, nil
		if c.unforcedOnVertex() {
			p.ToolChoice = &bfschemas.ResponsesToolChoice{ResponsesToolChoiceStr: bfschemas.Ptr(string(bfschemas.ResponsesToolChoiceTypeAuto))}
		}
	case schemaToolOrCall:
		p.ToolChoice = &bfschemas.ResponsesToolChoice{ResponsesToolChoiceStr: bfschemas.Ptr(string(bfschemas.ResponsesToolChoiceTypeRequired))}
	case callerToolOnly:
		p.Text = nil
		return "", nil
	default:
	}
	if !c.readBack() {
		return "", nil
	}
	return askForResponsesSchema(req, c.told())
}

func asksForSchema(p *bfschemas.ResponsesParameters) bool {
	return p != nil && p.Text != nil && p.Text.Format != nil && p.Text.Format.Type == "json_schema"
}

// releaseNone takes back Claude's own "none" on ordinary Bedrock, which would
// forbid the schema tool too. With the caller's tools gone, the schema tool is
// the only one the model can call.
func (c schemaToolCase) releaseNone(extra map[string]any) schemaToolCase {
	if c.provider != bfschemas.Bedrock {
		return c
	}
	if _, held := bedrockToolChoiceField(extra); held {
		withoutBedrockToolChoice(extra)
		c.choice = "none"
	}
	return c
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
