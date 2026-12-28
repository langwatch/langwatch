package evaluatorblock

import (
	"encoding/json"
	"errors"
	"strings"
)

const eventStreamMediaType = "text/event-stream"

// errNoResult is a stream that closed before the app sent its answer: the
// connection was cut, so the evaluation's outcome is unknown.
var errNoResult = errors.New("event stream ended without a result")

// streamedAnswer is the one `result` event the app sends: the status and JSON
// body the plain call would have answered.
type streamedAnswer struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

// unwrapEventStream turns an event-stream answer back into the status and
// body of the plain JSON call. Any other answer passes through unchanged.
func unwrapEventStream(contentType string, status int, body []byte) (int, []byte, error) {
	if status < 200 || status >= 300 || !strings.HasPrefix(contentType, eventStreamMediaType) {
		return status, body, nil
	}
	data, found := resultEventData(string(body))
	if !found {
		return 0, nil, errNoResult
	}
	var answer streamedAnswer
	if err := json.Unmarshal([]byte(data), &answer); err != nil {
		return 0, nil, err
	}
	return answer.Status, answer.Body, nil
}

// resultEventData finds the `result` event and joins its data lines. Comment
// lines (the app's keepalives) and other events are skipped.
func resultEventData(stream string) (string, bool) {
	for _, block := range strings.Split(strings.ReplaceAll(stream, "\r\n", "\n"), "\n\n") {
		name, data := parseEvent(block)
		if name == "result" {
			return data, true
		}
	}
	return "", false
}

func parseEvent(block string) (name, data string) {
	var lines []string
	for _, line := range strings.Split(block, "\n") {
		switch {
		case strings.HasPrefix(line, "event:"):
			name = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		case strings.HasPrefix(line, "data:"):
			lines = append(lines, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
	return name, strings.Join(lines, "\n")
}
