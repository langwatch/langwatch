package claudemodel

// Which models take an effort:
// https://platform.claude.com/docs/en/build-with-claude/effort

// firstEffort is the first release of each Claude line that takes an effort.
var firstEffort = map[string][2]int{
	"opus": {4, 5}, "sonnet": {4, 6}, "haiku": {5, 0}, "fable": {5, 0}, "mythos": {5, 0},
}

// TakesEffort reports a Claude model that takes its thinking level as an effort.
func TakesEffort(model string) bool {
	return fromRelease(model, firstEffort)
}
