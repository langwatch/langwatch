package claudemodel

// Which thinking types a model takes:
// https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration#thinking-types-by-model

// firstAlwaysThinking is the first release of each Claude line that answers 400
// to thinking "disabled".
var firstAlwaysThinking = map[string][2]int{
	"opus": {5, 5}, "sonnet": {5, 5}, "fable": {5, 0}, "mythos": {5, 0},
}

// IsClaude5 reports a release from Claude 5 on. These think unless told not to,
// take their thinking level as an effort and refuse a thinking budget.
func IsClaude5(model string) bool {
	_, version, ok := release(model)
	return ok && version[0] >= 5
}

// ThinkingOff is the thinking type that keeps a Claude 5 model from thinking
// before it answers, empty when the model cannot be kept from it.
func ThinkingOff(model string) string {
	if !fromRelease(model, firstAlwaysThinking) {
		return "disabled"
	}
	if line, version, _ := release(model); line == "sonnet" && version == [2]int{5, 5} {
		return "between_tools"
	}
	return ""
}

// AlwaysThinks reports a Claude model whose thinking cannot be turned off.
func AlwaysThinks(model string) bool {
	return ThinkingOff(model) == ""
}
