package llmsim

import (
	"encoding/json"
	"math"
	"slices"
	"strings"
)

// fieldsMarker starts a "/fields <object>" script: the values a JSON answer or a tool call's
// arguments take for the properties they name.
const fieldsMarker = "/fields {"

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
	// A prompt that carries the text as JSON escapes its quotes.
	for _, candidate := range []string{object, strings.ReplaceAll(object, `\"`, `"`)} {
		var fields map[string]any
		if json.NewDecoder(strings.NewReader(candidate)).Decode(&fields) == nil {
			return fields
		}
	}
	return nil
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
	if enum := asSlice(s["enum"]); len(enum) > 0 {
		return slices.Contains(enum, value)
	}
	if constant, ok := s["const"]; ok {
		return constant == value
	}
	for _, key := range []string{"anyOf", "oneOf"} {
		if alts := schemas(s[key]); len(alts) > 0 {
			return slices.ContainsFunc(alts, func(alt map[string]any) bool { return g.fits(alt, value, depth+1) })
		}
	}
	if items, ok := value.([]any); ok {
		each, _ := s["items"].(map[string]any)
		return schemaType(s) == "array" && !slices.ContainsFunc(items, func(item any) bool { return !g.fits(each, item, depth+1) })
	}
	return fitsType(schemaType(s), value)
}

func fitsType(want string, value any) bool {
	switch typed := value.(type) {
	case bool:
		return want == "boolean"
	case string:
		return want == "string"
	case float64:
		return want == "number" || (want == "integer" && typed == math.Trunc(typed))
	case map[string]any:
		return want == "object"
	}
	return want == "null"
}
