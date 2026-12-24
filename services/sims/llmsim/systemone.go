package llmsim

import (
	"encoding/json"
	"math"
	"slices"
)

// defaultSystemOneRefuse is what a sign-up judge call answers while the settings name none.
const defaultSystemOneRefuse = 0.1

// refuseChoice is the settings' refuse probability and the choice it stands for.
func (s *Server) refuseChoice() (float64, string) {
	p := defaultSystemOneRefuse
	if set := s.settings().SystemOneRefuse; set != nil {
		p = *set
	}
	if p >= 0.5 {
		return p, "refuse"
	}
	return p, "allow"
}

// screeningArgs answers the sign-up screening's `answer` tool: only a label of allow or refuse
// and a refuse_probability in percent. ok is false for any other tool.
func (s *Server) screeningArgs(t tool) (args string, ok bool) {
	properties, _ := t.schema["properties"].(map[string]any)
	label, _ := properties["label"].(map[string]any)
	refuse, _ := properties["refuse_probability"].(map[string]any)
	if t.name != "answer" || len(properties) != 2 || refuse["maximum"] != 100.0 ||
		!slices.Contains(asSlice(label["enum"]), any("refuse")) || !slices.Contains(asSlice(label["enum"]), any("allow")) {
		return "", false
	}
	p, choice := s.refuseChoice()
	b, _ := json.Marshal(map[string]any{"label": choice, "refuse_probability": math.Round(p*1e4) / 100})
	return string(b), true
}

// writeSystemOne answers TypeSafe's System One classify call, as the AI gateway relays it:
// every choice question gets the settings' refuse probability, so a run can pin the judge.
func (s *Server) writeSystemOne(pc *providerCall, body map[string]json.RawMessage) {
	p, choice := s.refuseChoice()
	var questions map[string]struct {
		Type string `json:"type"`
	}
	_ = json.Unmarshal(body["questions"], &questions)
	answers := map[string]any{}
	for id, q := range questions {
		if q.Type == "choice" {
			answers[id] = map[string]any{
				"type": "choice", "choice": choice,
				"probabilities": map[string]float64{"allow": 1 - p, "refuse": p},
			}
		}
	}
	in := len(body["state"])/4 + 1
	pc.rec.Dialect, pc.rec.Mode, pc.rec.InputTokens, pc.rec.OutputTokens = "systemone", "systemone", in, 1
	var model string
	_ = json.Unmarshal(body["model"], &model)
	out := map[string]any{
		"model": model, "answers": answers,
		"usage": map[string]int{"input_tokens": in, "output_tokens": 1},
	}
	// The console's call detail shows the reply; System One's is JSON, so it goes in as text.
	text, _ := json.Marshal(out)
	pc.rec.Response = &reply{Mode: "systemone", Text: string(text), Finish: "stop", In: in, Out: 1}
	writeJSON(pc.w, out)
}
