package llmexecutor

import (
	"errors"

	"github.com/langwatch/langwatch/pkg/claudemodel"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/litellm"
	"github.com/langwatch/langwatch/services/nlpgo/app"
	"github.com/langwatch/langwatch/services/nlpgo/app/jsonanswer"
)

// askedToolInstruction is what a model that cannot be forced to call the
// structured output tool is told instead.
const askedToolInstruction = "Answer only by calling the tool that returns the response as JSON, exactly once. Write no other text."

// errNoStructuredAnswer fails the block: prose passed on as its first output
// would reach the next one as if it were the declared field.
var errNoStructuredAnswer = errors.New(
	"the model answered without the structured output it was asked for: run it again, or pick another model")

// wasAskedForTool reports whether the request's structured output rests on a
// tool the model could leave uncalled.
func wasAskedForTool(req app.LLMRequest) bool {
	provider := req.Provider
	if provider == "" {
		provider, _ = litellm.SplitProviderModel(req.Model)
	}
	return req.ResponseFormat != nil && shouldUseToolUseForStructuredOutput(provider, req.Model) &&
		claudemodel.RefusesForcedTools(req.Model)
}

// answersWithJSON reports whether a response calls a tool or carries a JSON
// object in its text, read the way the engine reads it.
func answersWithJSON(resp *app.LLMResponse) bool {
	if len(resp.ToolCalls) > 0 {
		return true
	}
	_, ok := jsonanswer.Object(resp.Content)
	return ok
}
