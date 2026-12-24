package llmsim

import "encoding/json"

// defaultSystemOneRefuse is what a System One call answers while the settings name none.
const defaultSystemOneRefuse = 0.1

// writeSystemOne answers TypeSafe's System One classify call, as the AI gateway relays it:
// every choice question gets the settings' refuse probability, so a run can pin the judge.
func (s *Server) writeSystemOne(pc *providerCall, body map[string]json.RawMessage) {
	p := defaultSystemOneRefuse
	if set := s.settings().SystemOneRefuse; set != nil {
		p = *set
	}
	var questions map[string]struct {
		Type string `json:"type"`
	}
	_ = json.Unmarshal(body["questions"], &questions)
	choice := "allow"
	if p >= 0.5 {
		choice = "refuse"
	}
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
