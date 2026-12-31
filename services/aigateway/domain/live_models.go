package domain

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"
	"unicode"

	"github.com/tidwall/gjson"
)

// LiveModels are the models one Live session declaration or client event names.
type LiveModels struct {
	Session   string
	Delegated []string
	// Decisions is set when the session delegates to a decision model.
	Decisions bool
}

// liveFields are the fields of a Live client event that name a model or hold
// one that does. A nil entry is a value, not an object.
type liveFields map[string]liveFields

var liveDelegationFields = liveFields{"model": nil, "responses": {"model": nil}, "decisions": {"model": nil}}

var liveModelFields = liveFields{
	"type":       nil,
	"model":      nil,
	"session":    {"model": nil, "delegation": liveDelegationFields},
	"delegation": liveDelegationFields,
	"response":   {"model": nil},
}

// liveDelegatedModelFields are the fields of liveModelFields that name a model
// other than the session's own.
var liveDelegatedModelFields = []string{
	"model", "session.delegation.model", liveDelegatedModelField, "session.delegation.decisions.model",
	"delegation.model", "delegation.responses.model", "delegation.decisions.model", "response.model",
}

// ReadLiveModels reads the models a Live session declaration or client event
// names. The fields that lead to one have to stand once and be written plainly,
// so the gateway and the vendor read the same model. The second result says
// what is wrong with the event, and is empty when nothing is.
func ReadLiveModels(event []byte) (LiveModels, string) {
	var models LiveModels
	if !namesField(event, "model") && !namesField(event, "decisions") {
		return models, ""
	}
	if !json.Valid(event) {
		return models, liveEventNotJSON
	}
	if !gjson.ParseBytes(event).IsObject() {
		return models, "the event is not a JSON object"
	}
	problem := models.read(event, liveModelFields, "")
	return models, problem
}

// IsLiveAudio reports whether a Live client event only appends audio. It has to
// give its type once and plainly: an event in doubt is not taken for audio.
func IsLiveAudio(event []byte) bool {
	return !holdsEncodedLetters(event) && countField(event, "type") == 1 &&
		gjson.GetBytes(event, "type").String() == "session.input_audio.append"
}

var webScheme = regexp.MustCompile(`(?i)https?://`)

// LiveEventAddresses are the web addresses in the decoded text of a Live client
// event, with their schemes in lower case, as a JSON body. Nil when it has none.
// The problem says why an event cannot be read to its end.
func LiveEventAddresses(event []byte) (addresses []byte, problem string) {
	if !json.Valid(event) {
		return nil, liveEventNotJSON
	}
	if !bytes.Contains(event, []byte("://")) && bytes.IndexByte(event, '\\') < 0 {
		return nil, ""
	}
	found, err := findAddresses(event)
	if err != nil {
		return nil, liveEventNotJSON
	}
	if len(found) == 0 {
		return nil, ""
	}
	var body bytes.Buffer
	encoder := json.NewEncoder(&body)
	encoder.SetEscapeHTML(false)
	if encoder.Encode(map[string][]string{"addresses": found}) != nil {
		return nil, liveEventNotJSON
	}
	return body.Bytes(), ""
}

// findAddresses reads the decoded text of an event to its end.
func findAddresses(event []byte) ([]string, error) {
	var found []string
	decoder := json.NewDecoder(bytes.NewReader(event))
	decoder.UseNumber()
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return found, nil
		}
		if err != nil {
			return nil, err
		}
		text, _ := token.(string)
		if webScheme.MatchString(text) {
			found = append(found, strings.FieldsFunc(webScheme.ReplaceAllStringFunc(text, strings.ToLower), endsAddress)...)
		}
	}
}

func endsAddress(r rune) bool { return r == '"' || unicode.IsSpace(r) }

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
	if strings.HasSuffix(field, "delegation.decisions") && string(next.value) != "null" {
		m.Decisions = true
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
// events name no model and are the bulk of a call, so they are not parsed.
func namesField(event []byte, name string) bool {
	return holdsEncodedLetters(event) || countField(event, name) > 0
}

// holdsEncodedLetters reports an event that may spell a name in another way
// than letter by letter.
func holdsEncodedLetters(event []byte) bool {
	return bytes.IndexByte(event, 0) >= 0 || bytes.Contains(event, []byte(`\u`))
}

// countField counts the places where the quoted name stands, in any case.
func countField(event []byte, name string) int {
	quoted, count := []byte(`"`+name+`"`), 0
	for rest := event; ; {
		at := bytes.IndexByte(rest, '"')
		if at < 0 || len(rest)-at < len(quoted) {
			return count
		}
		if bytes.EqualFold(rest[at:at+len(quoted)], quoted) {
			count++
		}
		rest = rest[at+1:]
	}
}
