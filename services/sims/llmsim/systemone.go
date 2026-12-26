package llmsim

import (
	"encoding/json"
	"math"
	"slices"
)

// defaultSystemOneRefuse is what a System One call answers while the settings name none.
const defaultSystemOneRefuse = 0.1

// systemOneQuestion is one question of a classify call: a yes or no ("noul"), a score over named levels
// or a choice of categories.
type systemOneQuestion struct {
	Type     string          `json:"type"`
	Criteria json.RawMessage `json:"criteria"`
}

// writeSystemOne answers TypeSafe's System One classify call, as the AI gateway relays it. A "/fields"
// script in the text names the answer ("yes", "label" or "score"); without one a choice question gets the
// settings' refuse probability, so a run can pin the judge.
func (s *Server) writeSystemOne(pc *providerCall, body map[string]json.RawMessage) {
	p := defaultSystemOneRefuse
	if set := s.settings().SystemOneRefuse; set != nil {
		p = *set
	}
	var questions map[string]systemOneQuestion
	_ = json.Unmarshal(body["questions"], &questions)
	var state string
	_ = json.Unmarshal(body["state"], &state)
	fields := fieldsIn(state)
	answers := map[string]any{}
	for id, q := range questions {
		if answer := q.answer(fields, p); answer != nil {
			answers[id] = answer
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

func (q systemOneQuestion) answer(fields map[string]any, refuse float64) map[string]any {
	switch q.Type {
	case "choice":
		return q.choice(fields, refuse)
	case "noul":
		yes, _ := fields["yes"].(bool)
		return map[string]any{"type": "noul", "noul": map[bool]float64{true: 0.98, false: 0.02}[yes]}
	case "score":
		var levels []string
		_ = json.Unmarshal(q.Criteria, &levels)
		score, _ := fields["score"].(float64)
		return map[string]any{"type": "score", "score": math.Min(math.Max(score, 0), float64(max(len(levels)-1, 0)))}
	}
	return nil
}

// choice answers the scripted label when it is one of the categories, else allow or refuse.
func (q systemOneQuestion) choice(fields map[string]any, refuse float64) map[string]any {
	if label, ok := fields["label"].(string); ok && slices.Contains(q.categories(), label) {
		probabilities := map[string]float64{}
		for _, category := range q.categories() {
			probabilities[category] = 0
		}
		probabilities[label] = 1
		return map[string]any{"type": "choice", "choice": label, "probabilities": probabilities}
	}
	choice := "allow"
	if refuse >= 0.5 {
		choice = "refuse"
	}
	return map[string]any{"type": "choice", "choice": choice, "probabilities": map[string]float64{"allow": 1 - refuse, "refuse": refuse}}
}

func (q systemOneQuestion) categories() []string {
	var criteria map[string]json.RawMessage
	_ = json.Unmarshal(q.Criteria, &criteria)
	names := make([]string, 0, len(criteria))
	for name := range criteria {
		names = append(names, name)
	}
	return names
}
