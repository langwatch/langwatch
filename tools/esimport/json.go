package esimport

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"time"
)

type object = map[string]any

var errTrailing = errors.New("text after the JSON value")

func objectOf(value any) object {
	out, _ := value.(map[string]any)
	return out
}

// listOf answers a list as it is and a single object as a list of one: a document indexed with
// one entry instead of an array reads the same to Elasticsearch.
func listOf(value any) []any {
	switch typed := value.(type) {
	case []any:
		return typed
	case map[string]any:
		return []any{typed}
	default:
		return nil
	}
}

func isEmpty(value any) bool {
	return value == nil || value == ""
}

// textOf answers a string for any scalar, and compact JSON for the rest.
func textOf(value any) string {
	switch typed := value.(type) {
	case nil:
		return ""
	case string:
		return typed
	case json.Number:
		return typed.String()
	default:
		return compactJSON(value)
	}
}

func compactJSON(value any) string {
	out, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return string(out)
}

func numberOf(value any) (float64, bool) {
	var out float64
	var err error
	switch typed := value.(type) {
	case json.Number:
		out, err = typed.Float64()
	case string:
		out, err = strconv.ParseFloat(typed, 64)
	default:
		return 0, false
	}
	return out, err == nil && !math.IsNaN(out) && !math.IsInf(out, 0)
}

// millisOf reads a date field: epoch milliseconds, or the ISO text older writers sent.
func millisOf(value any) (int64, bool) {
	if number, ok := numberOf(value); ok {
		return int64(number), number > 0
	}
	text, _ := value.(string)
	at, err := time.Parse(time.RFC3339Nano, text)
	return at.UnixMilli(), err == nil
}

// firstMillis answers the first of the values that is a date.
func firstMillis(values ...any) (int64, bool) {
	for _, value := range values {
		if at, ok := millisOf(value); ok {
			return at, true
		}
	}
	return 0, false
}

func firstText(values ...any) string {
	for _, value := range values {
		if text := textOf(value); text != "" {
			return text
		}
	}
	return ""
}

// derivedID names a thing the document gave no usable id, the same on every run.
func derivedID(parts ...string) string {
	hash := sha256.New()
	for _, part := range parts {
		_, _ = hash.Write([]byte(part))
		_, _ = hash.Write([]byte{0})
	}
	return hex.EncodeToString(hash.Sum(nil))[:32]
}
