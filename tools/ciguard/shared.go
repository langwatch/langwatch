package ciguard

import (
	"regexp"
	"strconv"
	"strings"
)

// fullSHAPattern matches a full 40-character commit SHA, the only ref a pinned
// action may carry.
var fullSHAPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)

// minutes reads a positive whole number of minutes from a YAML int or a
// numeric string; an expression or anything else is not a number.
func minutes(value any) (int, bool) {
	var n int
	switch v := value.(type) {
	case int:
		n = v
	case string:
		parsed, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			return 0, false
		}
		n = parsed
	default:
		return 0, false
	}

	return n, n > 0
}
