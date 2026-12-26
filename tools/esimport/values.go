package esimport

import (
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strconv"
	"strings"
)

func number(value int64) json.Number {
	return json.Number(strconv.FormatInt(value, 10))
}

// value decodes a span's input or output: its type, and the value as JSON text.
func (r traceReader) value(raw any) any {
	typed := objectOf(raw)
	if typed == nil || typed["value"] == nil {
		return nil
	}
	text, isText := typed["value"].(string)
	if !isText {
		return r.typedValue(textOf(typed["type"]), typed["value"])
	}
	decoded, err := decodeJSON([]byte(text))
	if err != nil {
		return object{"type": "raw", "value": text}
	}
	return r.typedValue(textOf(typed["type"]), decoded)
}

func (r traceReader) typedValue(kind string, value any) object {
	_, isText := value.(string)
	list, isList := value.([]any)
	switch {
	case (kind == "text" || kind == "raw") && isText,
		kind == "evaluation_result", kind == "guardrail_result":
		return object{"type": kind, "value": value}
	case kind == "chat_messages" && isList && !r.plain && allObjects(list):
		return object{"type": kind, "value": list}
	case kind == "list" && isList && allTyped(list):
		items := make([]any, 0, len(list))
		for _, entry := range list {
			item := objectOf(entry)
			items = append(items, r.typedValue(textOf(item["type"]), item["value"]))
		}
		return object{"type": kind, "value": items}
	default:
		return object{"type": "json", "value": value}
	}
}

func allObjects(list []any) bool {
	return !slices.ContainsFunc(list, func(entry any) bool { return objectOf(entry) == nil })
}

func allTyped(list []any) bool {
	return !slices.ContainsFunc(list, func(entry any) bool {
		_, hasValue := objectOf(entry)["value"]
		return !hasValue
	})
}

func decodeJSON(raw []byte) (any, error) {
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	var out any
	err := decoder.Decode(&out)
	if err != nil {
		return nil, err
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return nil, errTrailing
	}
	return out, nil
}

// searchHelpers are kept in the index for its filters. The topics belong to the old clustering.
var searchHelpers = []string{"all_keys", "custom", "topic_id", "subtopic_id"}

// metadataOf joins the reserved fields with the custom ones, which the index kept under "custom".
func metadataOf(raw object) object {
	out := object{}
	for key, value := range objectOf(raw["custom"]) {
		put(out, key, customValue(value))
	}
	for key, value := range raw {
		if !slices.Contains(searchHelpers, key) {
			put(out, key, customValue(value))
		}
	}
	for _, key := range []string{"thread_id", "user_id", "customer_id", "sdk_version", "sdk_language"} {
		if value, ok := out[key]; ok {
			out[key] = textOf(value)
		}
	}
	if labels, ok := out["labels"]; ok {
		out["labels"] = labelsOf(labels)
	}
	return out
}

func labelsOf(value any) []string {
	out := []string{}
	list, isList := value.([]any)
	if !isList {
		list = []any{value}
	}
	for _, entry := range list {
		if label := textOf(entry); label != "" {
			out = append(out, label)
		}
	}
	return out
}

// customValue keeps what custom metadata may hold, two levels of objects, and writes anything
// deeper as JSON text.
func customValue(value any) any {
	if fitsDepth(value, 2) {
		return value
	}
	return compactJSON(value)
}

func fitsDepth(value any, depth int) bool {
	switch typed := value.(type) {
	case []any:
		return depth == 2 && !slices.ContainsFunc(typed, func(entry any) bool { return !isScalar(entry) })
	case map[string]any:
		return fitsObject(typed, depth)
	default:
		return true
	}
}

func fitsObject(value object, depth int) bool {
	nested := 0
	for _, entry := range value {
		if isScalar(entry) {
			continue
		}
		child, isObject := entry.(map[string]any)
		if depth < 2 || !isObject || !fitsObject(child, 1) {
			return false
		}
		nested++
	}
	return nested == 0 || nested == len(value)
}

func isScalar(value any) bool {
	switch value.(type) {
	case []any, map[string]any:
		return false
	default:
		return true
	}
}
