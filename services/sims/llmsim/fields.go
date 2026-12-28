package llmsim

import (
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
	"unicode/utf8"
)

// fieldsMarker starts a "/fields <object>" script: the values a JSON answer or a tool call's
// arguments take for the properties they name.
const fieldsMarker = "/fields {"

// maxQuoteLayers is how often a script may be quoted: a prompt that carries JSON inside JSON quotes it twice.
const maxQuoteLayers = 4

// scriptedFields is the last "/fields <object>" any user message holds, wherever it stands in the text:
// a judge's prompt quotes the text it judges, so the script rarely starts the line it was written on.
func scriptedFields(turns []turn) map[string]any {
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].role != "user" {
			continue
		}
		if fields := fieldsIn(turns[i].text); fields != nil {
			return fields
		}
	}
	return nil
}

// scriptedReply answers a request whose shape only its prompt gives: an offered tool nothing forces, a schema
// written into the text, or a json_object call with no schema at all. ok is false when the usual reply fits.
func scriptedReply(req request, g *schemaGen) (reply, bool) {
	if req.schema != nil {
		return reply{}, false
	}
	if len(req.tools) > 0 {
		return toolReply(req, g), len(req.last().results) == 0
	}
	schema := promptObjectSchema(req.turns)
	if schema == nil && !req.jsonObject {
		return reply{}, false
	}
	var answer any = g.fields
	if schema != nil {
		g.root = schema
		answer = g.value(schema, 0)
	}
	text, _ := json.Marshal(answer)
	return reply{Mode: "json", Text: string(text), Finish: "stop"}, true
}

func fieldsIn(text string) map[string]any {
	at := strings.LastIndex(text, fieldsMarker)
	if at < 0 {
		return nil
	}
	object := text[at+len(fieldsMarker)-1:]
	for range maxQuoteLayers {
		var fields map[string]any
		if json.NewDecoder(strings.NewReader(object)).Decode(&fields) == nil {
			return fields
		}
		var ok bool
		if object, ok = unquoted(object); !ok {
			return nil
		}
	}
	return nil
}

// unquoted decodes one JSON string layer: text starts inside a quoted string and runs to its closing quote.
func unquoted(text string) (string, bool) {
	end := 0
	for end < len(text) && text[end] != '"' {
		if text[end] == '\\' {
			end++
		}
		end++
	}
	var out string
	err := json.Unmarshal([]byte(`"`+text[:min(end, len(text))]+`"`), &out)
	return out, err == nil
}

// scripted is the value the script gives this property: its own, or the first one of a list that fits, for a
// script read by two prompts that name the same answer differently.
func (g *schemaGen) scripted(s map[string]any, name string) (any, bool) {
	value, ok := g.fields[name]
	if !ok || g.fits(s, value, 0) {
		return value, ok
	}
	for _, each := range asSlice(value) {
		if g.fits(s, each, 0) {
			return each, true
		}
	}
	return nil, false
}

// unscripted is the text without the script at its end: a script steers the answer and is no part of the text.
func unscripted(text string) string {
	if at := strings.LastIndex(text, fieldsMarker); at >= 0 {
		return strings.TrimSpace(text[:at])
	}
	return text
}

// fits answers whether a scripted value satisfies the property's schema; one that does not is left to the
// generator, so a script written for one prompt never breaks the shape another prompt asked for.
func (g *schemaGen) fits(s map[string]any, value any, depth int) bool {
	if depth > maxSchemaDepth {
		return false
	}
	if ref, ok := s["$ref"].(string); ok {
		target := g.resolve(ref)
		return target != nil && g.fits(target, value, depth+1)
	}
	equal := func(other any) bool { return reflect.DeepEqual(other, value) }
	if enum := asSlice(s["enum"]); len(enum) > 0 {
		return slices.ContainsFunc(enum, equal)
	}
	if constant, ok := s["const"]; ok {
		return equal(constant)
	}
	for _, key := range []string{"anyOf", "oneOf"} {
		if alts := schemas(s[key]); len(alts) > 0 {
			return slices.ContainsFunc(alts, func(alt map[string]any) bool { return g.fits(alt, value, depth+1) })
		}
	}
	if all := schemas(s["allOf"]); len(all) > 0 {
		return g.fits(mergeAll(s, all), value, depth+1)
	}
	return g.fitsType(s, value, depth)
}

// fitsType checks a value against the types and the limits a schema without alternatives declares.
func (g *schemaGen) fitsType(s map[string]any, value any, depth int) bool {
	allowed := func(name string) bool { return slices.Contains(schemaTypes(s), name) }
	switch typed := value.(type) {
	case bool:
		return allowed("boolean")
	case string:
		return allowed("string") && within(s, "Length", utf8.RuneCountInString(typed))
	case float64:
		return (allowed("number") || (allowed("integer") && typed == math.Trunc(typed))) && inRange(s, typed)
	case map[string]any:
		return allowed("object") && g.fitsObject(s, typed, depth)
	case []any:
		return allowed("array") && within(s, "Items", len(typed)) && g.fitsItems(s, typed, depth)
	}
	return allowed("null")
}

// fitsObject wants every required property, and each property the schema knows in its own shape.
func (g *schemaGen) fitsObject(s, value map[string]any, depth int) bool {
	missing := func(name any) bool {
		key, _ := name.(string)
		_, given := value[key]
		return !given
	}
	if slices.ContainsFunc(asSlice(s["required"]), missing) {
		return false
	}
	props, _ := s["properties"].(map[string]any)
	for name, each := range value {
		property, known := props[name].(map[string]any)
		if known && !g.fits(property, each, depth+1) {
			return false
		}
		if !known && s["additionalProperties"] == false {
			return false
		}
	}
	return true
}

func (g *schemaGen) fitsItems(s map[string]any, items []any, depth int) bool {
	prefix := schemas(s["prefixItems"])
	rest, hasRest := s["items"].(map[string]any)
	for index, item := range items {
		each, known := rest, hasRest
		if index < len(prefix) {
			each, known = prefix[index], true
		}
		if known && !g.fits(each, item, depth+1) {
			return false
		}
	}
	return true
}

// schemaTypes are every type a schema allows, or the one its keywords imply.
func schemaTypes(s map[string]any) []string {
	var names []string
	for _, each := range asSlice(s["type"]) {
		if name, ok := each.(string); ok {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return []string{schemaType(s)}
	}
	return names
}

// within checks a length against minLength and maxLength, or minItems and maxItems.
func within(s map[string]any, of string, length int) bool {
	return length >= intField(s, "min"+of, 0) && length <= intField(s, "max"+of, math.MaxInt)
}

func inRange(s map[string]any, value float64) bool {
	for key, holds := range map[string]func(limit float64) bool{
		"minimum":          func(limit float64) bool { return value >= limit },
		"maximum":          func(limit float64) bool { return value <= limit },
		"exclusiveMinimum": func(limit float64) bool { return value > limit },
		"exclusiveMaximum": func(limit float64) bool { return value < limit },
	} {
		if limit, ok := s[key].(float64); ok && !holds(limit) {
			return false
		}
	}
	return true
}
