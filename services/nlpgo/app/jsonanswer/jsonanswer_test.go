package jsonanswer

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestObject(t *testing.T) {
	one := map[string]any{"a": 1.0}
	cases := []struct {
		name string
		in   string
		want map[string]any
	}{
		{"plain object", `{"a":1}`, one},
		{"json fence", "```json\n{\"a\":1}\n```", one},
		{"uppercase tag", "```JSON\n{\"a\":1}\n```", one},
		{"bare fence", "```\n{\"a\":1}\n```", one},
		{"leading whitespace", "  ```json\n{\"a\":1}\n```  ", one},
		{"no closing fence", "```json\n{\"a\":1}", one},
		{"fence inside a string", "```json\n{\"a\":\"x```y\"}\n```", map[string]any{"a": "x```y"}},
		{"prose around", `prefix {"a":1} suffix`, one},
		{"braces in the prose after", `{"a":1} where {x} is unset`, one},
		{"brace inside a string", `{"a":"}"}`, map[string]any{"a": "}"}},
		{"escaped quote inside a string", `{"a":"x\"}y"}`, map[string]any{"a": `x"}y`}},
		{"nested object", `{"a":{"b":2}}`, map[string]any{"a": map[string]any{"b": 2.0}}},
		{"no object", `just text, no braces`, nil},
		{"unbalanced", `{"a":1`, nil},
		{"not JSON", `{x}`, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := Object(tc.in)
			assert.Equal(t, tc.want != nil, ok)
			assert.Equal(t, tc.want, got)
		})
	}
}
