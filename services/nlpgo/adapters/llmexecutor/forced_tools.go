package llmexecutor

import (
	"regexp"
	"strconv"
	"strings"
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
