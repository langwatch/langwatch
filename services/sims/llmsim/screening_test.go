package llmsim

import "testing"

// @scenario "The sign-up screening's forced answer tool gets the refuse probability the settings name"
func TestScreeningArgsAnswerOnlyTheScreeningTool(t *testing.T) {
	s := NewServer(Config{Stack: "test"})
	schema := func(maximum float64, extra string) map[string]any {
		properties := map[string]any{
			"label":              map[string]any{"type": "string", "enum": []any{"allow", "refuse"}},
			"refuse_probability": map[string]any{"type": "number", "minimum": 0.0, "maximum": maximum},
		}
		if extra != "" {
			properties[extra] = map[string]any{"type": "string"}
		}
		return map[string]any{"type": "object", "properties": properties}
	}
	if args, ok := s.screeningArgs(tool{name: "answer", schema: schema(100, "")}); !ok || args != `{"label":"allow","refuse_probability":10}` {
		t.Fatalf("screening tool answered %q, %v", args, ok)
	}
	for name, other := range map[string]tool{
		"another name":     {name: "risk_summary", schema: schema(100, "")},
		"a 0 to 1 scale":   {name: "answer", schema: schema(1, "")},
		"another field":    {name: "answer", schema: schema(100, "reason")},
		"no schema at all": {name: "answer"},
	} {
		if args, ok := s.screeningArgs(other); ok {
			t.Errorf("%s was answered as the screening: %s", name, args)
		}
	}
}
