package domain

import (
	"bytes"
	"encoding/json"
	"strings"

	"github.com/tidwall/gjson"
)

// LiveModels are the models one Live session declaration or client event names.
type LiveModels struct {
	Session   string
	Delegated []string
}

// liveFields are the fields of a Live client event that name a model or hold
// one that does. A nil entry is a value, not an object.
type liveFields map[string]liveFields

var liveDelegationFields = liveFields{"model": nil, "responses": {"model": nil}}

var liveModelFields = liveFields{
	"type":       nil,
	"model":      nil,
	"session":    {"model": nil, "delegation": liveDelegationFields},
	"delegation": liveDelegationFields,
	"response":   {"model": nil},
}

// ReadLiveModels reads the models a Live session declaration or client event
// names. The fields that lead to one have to stand once and be written plainly,
// so the gateway and the vendor read the same model. The second result says
// what is wrong with the event, and is empty when nothing is.
func ReadLiveModels(event []byte) (LiveModels, string) {
	var models LiveModels
	if !namesField(event, "model") {
		return models, ""
	}
	if !json.Valid(event) {
		return models, "the event is not valid JSON"
	}
	if !gjson.ParseBytes(event).IsObject() {
		return models, "the event is not a JSON object"
	}
	problem := models.read(event, liveModelFields, "")
	return models, problem
}

// NamesLiveSession reports whether a Live client event holds session settings.
func NamesLiveSession(event []byte) bool { return namesField(event, "session") }

const liveEventNotJSON = "the event is not valid JSON"

func (m *LiveModels) read(object []byte, fields liveFields, prefix string) string {
	decoder := json.NewDecoder(bytes.NewReader(object))
	_, _ = decoder.Token() // the opening brace
	seen := make(map[string]bool, len(fields))
	for decoder.More() {
		next, err := nextLiveField(decoder, object)
		if err != nil {
			return liveEventNotJSON
		}
		inner, known := fields[next.name]
		if !known {
			continue
		}
		field := prefix + next.name
		if seen[field] {
			return "the field " + field + " is given more than once"
		}
		seen[field] = true
		if problem := m.take(field, inner, next); problem != "" {
			return problem
		}
	}
	return ""
}

type liveField struct {
	name  string
	plain bool
	value json.RawMessage
}

func nextLiveField(decoder *json.Decoder, object []byte) (liveField, error) {
	var field liveField
	token, err := decoder.Token()
	if err != nil {
		return field, err
	}
	key, _ := token.(string)
	field.name = strings.ToLower(key)
	field.plain = bytes.HasSuffix(object[:decoder.InputOffset()], []byte(`"`+field.name+`"`))
	return field, decoder.Decode(&field.value)
}

// take reads the value of one field: a model, or an object that may name one.
func (m *LiveModels) take(field string, inner liveFields, next liveField) string {
	if !next.plain {
		return "write the field " + field + " in plain lowercase letters"
	}
	if inner != nil && gjson.ParseBytes(next.value).IsObject() {
		return m.read(next.value, inner, field+".")
	}
	if field == "model" || strings.HasSuffix(field, ".model") {
		m.add(field, next.value)
	}
	return ""
}

func (m *LiveModels) add(field string, value json.RawMessage) {
	var model string
	if err := json.Unmarshal(value, &model); err != nil {
		model = string(value)
	}
	model = strings.TrimSpace(model)
	switch {
	case model == "":
	case field == realtimeSessionModelField:
		m.Session = model
	default:
		m.Delegated = append(m.Delegated, model)
	}
}

// namesField reports whether an event may hold a field of this name. Audio
// events name none and are the bulk of a call, so they are not parsed.
func namesField(event []byte, name string) bool {
	if bytes.IndexByte(event, 0) >= 0 || bytes.Contains(event, []byte(`\u`)) {
		return true
	}
	quoted := []byte(`"` + name + `"`)
	for rest := event; ; {
		at := bytes.IndexByte(rest, '"')
		if at < 0 || len(rest)-at < len(quoted) {
			return false
		}
		if bytes.EqualFold(rest[at:at+len(quoted)], quoted) {
			return true
		}
		rest = rest[at+1:]
	}
}
