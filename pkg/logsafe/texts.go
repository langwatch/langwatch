package logsafe

import (
	"reflect"
	"regexp"
	"slices"

	"github.com/tidwall/gjson"
)

// maxDepth ends the walk of a value that refers back to itself.
const maxDepth = 24

var (
	identifier = regexp.MustCompile(`^[\w.:/@-]{1,120}$`)
	word       = regexp.MustCompile(`\w+`)
)

// Identifier returns a code, a type or a name as it is, and nothing for a
// sentence put in its place.
func Identifier(text string) string {
	if identifier.MatchString(text) {
		return text
	}
	return ""
}

// appendTexts adds every string in a value. Bytes are read as JSON when they
// are JSON. A model's name is a fact we log and providers name it in their
// refusals, so it does not count as content.
func appendTexts(texts []string, source any) []string {
	return appendValue(texts, reflect.ValueOf(source), 0)
}

func appendValue(texts []string, v reflect.Value, depth int) []string {
	if depth > maxDepth {
		return texts
	}
	switch v.Kind() {
	case reflect.String:
		return appendText(texts, v.String())
	case reflect.Pointer, reflect.Interface:
		return appendValue(texts, v.Elem(), depth+1)
	case reflect.Slice:
		if v.Type().Elem().Kind() == reflect.Uint8 {
			return appendBytes(texts, v.Bytes())
		}
	default:
	}
	for _, part := range entriesOf(v) {
		if !isModelName(part.name, part.value) {
			texts = appendValue(texts, part.value, depth+1)
		}
	}
	return texts
}

// entry is one part of a value, with the name a struct or a map gives it.
type entry struct {
	name  string
	value reflect.Value
}

func entriesOf(v reflect.Value) []entry {
	var entries []entry
	switch v.Kind() {
	case reflect.Struct:
		for i := range v.NumField() {
			entries = append(entries, entry{v.Type().Field(i).Name, v.Field(i)})
		}
	case reflect.Map:
		for _, key := range v.MapKeys() {
			entries = append(entries, entry{key.String(), v.MapIndex(key)})
		}
	case reflect.Slice, reflect.Array:
		for i := range v.Len() {
			entries = append(entries, entry{"", v.Index(i)})
		}
	default:
	}
	return entries
}

func isModelName(name string, v reflect.Value) bool {
	for v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface {
		v = v.Elem()
	}
	return (name == "model" || name == "Model") && v.Kind() == reflect.String && Identifier(v.String()) != ""
}

func appendBytes(texts []string, body []byte) []string {
	if !gjson.ValidBytes(body) {
		return appendText(texts, string(body))
	}
	return appendJSON(texts, gjson.ParseBytes(body), 0)
}

func appendJSON(texts []string, value gjson.Result, depth int) []string {
	if value.Type == gjson.String {
		return appendText(texts, value.Str)
	}
	if depth > maxDepth || (!value.IsObject() && !value.IsArray()) {
		return texts
	}
	value.ForEach(func(key, part gjson.Result) bool {
		if key.Str != "model" || part.Type != gjson.String || Identifier(part.Str) == "" {
			texts = appendJSON(texts, part, depth+1)
		}
		return true
	})
	return texts
}

func appendText(texts []string, text string) []string {
	if text == "" {
		return texts
	}
	return append(texts, text)
}

// Fields returns the top-level field names of a JSON request.
func Fields(body []byte) []string {
	var names []string
	if parsed := gjson.ParseBytes(body); parsed.IsObject() {
		parsed.ForEach(func(key, _ gjson.Result) bool {
			names = append(names, key.Str)
			return true
		})
	}
	return names
}

// fields returns the names of the parameters the request sent.
func (c *Content) fields() []string {
	var names []string
	for _, source := range c.sources {
		switch sent := source.(type) {
		case []byte:
			names = append(names, Fields(sent)...)
		case map[string][]string:
			for name := range sent {
				names = append(names, name)
			}
		}
	}
	return names
}

// Model returns the model a JSON or form request names, when it is one word.
func (c *Content) Model() string {
	for _, source := range c.sources {
		switch sent := source.(type) {
		case []byte:
			if model := gjson.GetBytes(sent, "model"); model.Type == gjson.String {
				return Identifier(model.Str)
			}
		case map[string][]string:
			if values := sent["model"]; len(values) > 0 {
				return Identifier(values[0])
			}
		}
	}
	return ""
}

// named returns the sent parameters a text speaks of. They are names we sent,
// so the text tells which one was refused without being quoted.
func named(sent []string, text string) []string {
	var found []string
	for _, candidate := range word.FindAllString(text, -1) {
		if slices.Contains(sent, candidate) && !slices.Contains(found, candidate) {
			found = append(found, candidate)
		}
	}
	return found
}
