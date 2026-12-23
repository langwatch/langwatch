// Package jsonanswer reads the JSON object out of a model's text answer.
package jsonanswer

import (
	"encoding/json"
	"strings"
)

// Object parses the first JSON object in a completion. Models, notably Claude,
// put a markdown fence or prose around it even when a JSON response_format is
// asked for; both are ignored.
func Object(content string) (map[string]any, bool) {
	start := strings.IndexByte(content, '{')
	if start == -1 {
		return nil, false
	}
	var parsed map[string]any
	if err := json.NewDecoder(strings.NewReader(content[start:])).Decode(&parsed); err != nil {
		return nil, false
	}
	return parsed, true
}
