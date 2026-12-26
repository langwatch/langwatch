// Package claudemodel holds what the Go services know about a Claude model from
// its id alone.
package claudemodel

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// firstUnforceable is the first release of each Claude line that answers 400
// to a forced tool. It mirrors judgeVerdictWireOf in the model-provider module
// (ADR-236).
var firstUnforceable = map[string][2]int{
	"opus": {5, 5}, "sonnet": {5, 5}, "fable": {5, 1}, "mythos": {5, 1}, "haiku": {5, 6},
}

var claudeID = regexp.MustCompile(`claude-([a-z]+)-(\d{1,2})(?:[-.](\d{1,2}))?(?:\D|$)`)

// release reads the line and the version out of a Claude model's id.
func release(model string) (line string, version [2]int, ok bool) {
	found := claudeID.FindStringSubmatch(strings.ToLower(model))
	if found == nil {
		return "", version, false
	}
	version[0], _ = strconv.Atoi(found[2])
	version[1], _ = strconv.Atoi(found[3])
	return found[1], version, true
}

// fromRelease reports whether the model is at least its line's release in the
// table.
func fromRelease(model string, table map[string][2]int) bool {
	line, version, ok := release(model)
	first, listed := table[line]
	return ok && listed && slices.Compare(version[:], first[:]) >= 0
}

// RefusesForcedTools reports whether the Claude model takes only a tool it may
// choose to call.
func RefusesForcedTools(model string) bool {
	return fromRelease(model, firstUnforceable)
}
