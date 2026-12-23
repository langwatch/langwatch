package llmexecutor

import (
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"

	"github.com/langwatch/langwatch/services/nlpgo/adapters/litellm"
	"github.com/langwatch/langwatch/services/nlpgo/app"
)

// askedToolInstruction is what a model that cannot be forced to call the
// structured output tool is told instead.
const askedToolInstruction = "Answer only by calling the tool that returns the response as JSON, exactly once. Write no other text."

// firstUnforceable is the first release of each Claude line that answers 400
// to a forced tool. It mirrors judgeVerdictWireOf in the model-provider module
// (ADR-236).
var firstUnforceable = map[string][2]int{
	"opus": {5, 5}, "sonnet": {5, 5}, "fable": {5, 1}, "mythos": {5, 1}, "haiku": {5, 6},
}

var claudeID = regexp.MustCompile(`claude-([a-z]+)-(\d{1,2})(?:[-.](\d{1,2}))?(?:\D|$)`)

// refusesForcedTools reports whether the Claude model takes only a tool it may
// choose to call.
func refusesForcedTools(model string) bool {
	found := claudeID.FindStringSubmatch(strings.ToLower(model))
	if found == nil {
		return false
	}
	first, ok := firstUnforceable[found[1]]
	if !ok {
		return false
	}
	major, _ := strconv.Atoi(found[2])
	minor, _ := strconv.Atoi(found[3])
	return major > first[0] || (major == first[0] && minor >= first[1])
}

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
		refusesForcedTools(req.Model)
}

// answersWithJSON reports whether a response calls a tool or carries a JSON
// object in its text.
func answersWithJSON(resp *app.LLMResponse) bool {
	if len(resp.ToolCalls) > 0 {
		return true
	}
	start, end := strings.Index(resp.Content, "{"), strings.LastIndex(resp.Content, "}")
	return start >= 0 && end > start && json.Valid([]byte(resp.Content[start:end+1]))
}
