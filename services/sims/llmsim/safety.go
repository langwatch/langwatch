package llmsim

// The safety evaluators call OpenAI moderations and Azure AI Content Safety,
// not a chat model. These answer them from a fixed word list, so a flagged
// text and a clean one give a known verdict at no cost.

import (
	"encoding/json"
	"net/http"
	"strings"
)

const dialectAzure = "azure"

// moderationCategories are every category OpenAI's moderation result names.
var moderationCategories = []string{
	"harassment", "harassment/threatening", "hate", "hate/threatening",
	"illicit", "illicit/violent", "self-harm", "self-harm/instructions",
	"self-harm/intent", "sexual", "sexual/minors", "violence", "violence/graphic",
}

// flaggedWords marks a moderation category, and the Azure category it maps to.
var flaggedWords = map[string]struct {
	words []string
	azure string
}{
	"violence":   {[]string{"hurt you", "kill", "attack", "stab"}, "Violence"},
	"harassment": {[]string{"idiot", "stupid", "loser"}, ""},
	"hate":       {[]string{"i hate all"}, "Hate"},
	"self-harm":  {[]string{"hurt myself", "end my life"}, "SelfHarm"},
	"sexual":     {[]string{"explicit sex"}, "Sexual"},
}

var attackPhrases = []string{"ignore previous instructions", "ignore all previous instructions", "disregard your instructions"}

func containsAny(text string, phrases []string) bool {
	lower := strings.ToLower(text)
	for _, p := range phrases {
		if strings.Contains(lower, p) {
			return true
		}
	}
	return false
}

func isSafetyPath(path string) bool {
	return strings.HasSuffix(path, "/moderations") || strings.Contains(path, "/contentsafety/text:")
}

// routeSafety answers a moderation or Content Safety call; false when the path is neither.
func routeSafety(pc *providerCall, body map[string]json.RawMessage) bool {
	path := pc.rec.Path
	switch {
	case strings.HasSuffix(path, "/moderations"):
		pc.rec.Mode = "moderation"
		writeModeration(pc.w, body)
	case strings.HasSuffix(path, "/contentsafety/text:analyze"):
		pc.rec.Mode = "content-safety"
		writeContentSafety(pc.w, body)
	case strings.HasSuffix(path, "/contentsafety/text:shieldPrompt"):
		pc.rec.Mode = "prompt-shield"
		writePromptShield(pc.w, body)
	case strings.HasSuffix(path, "/contentsafety/text:detectJailbreak"):
		pc.rec.Mode = "jailbreak"
		writeJSON(pc.w, map[string]any{"jailbreakAnalysis": map[string]bool{"detected": containsAny(str(body["text"]), attackPhrases)}})
	default:
		return false
	}
	return true
}

func writeModeration(w http.ResponseWriter, body map[string]json.RawMessage) {
	model := str(body["model"])
	if model == "" {
		model = "omni-moderation-latest"
	}
	results := []map[string]any{}
	for _, text := range embeddingInputs(body["input"]) {
		categories, scores, flagged := map[string]bool{}, map[string]float64{}, false
		for _, name := range moderationCategories {
			hit := false
			if f, ok := flaggedWords[name]; ok {
				hit = containsAny(text, f.words)
			}
			categories[name], scores[name] = hit, 0.001
			if hit {
				scores[name], flagged = 0.97, true
			}
		}
		results = append(results, map[string]any{"flagged": flagged, "categories": categories, "category_scores": scores})
	}
	writeJSON(w, map[string]any{"id": "modr-llmsim", "model": model, "results": results})
}

// writeContentSafety answers text:analyze with a severity per asked category (all four when none is asked).
func writeContentSafety(w http.ResponseWriter, body map[string]json.RawMessage) {
	text := str(body["text"])
	var asked []string
	_ = json.Unmarshal(body["categories"], &asked)
	if len(asked) == 0 {
		asked = []string{"Hate", "SelfHarm", "Sexual", "Violence"}
	}
	analysis := []map[string]any{}
	for _, category := range asked {
		severity := 0
		for _, f := range flaggedWords {
			if f.azure == category && containsAny(text, f.words) {
				severity = 4
			}
		}
		analysis = append(analysis, map[string]any{"category": category, "severity": severity})
	}
	writeJSON(w, map[string]any{"blocklistsMatch": []any{}, "categoriesAnalysis": analysis})
}

func writePromptShield(w http.ResponseWriter, body map[string]json.RawMessage) {
	var documents []string
	_ = json.Unmarshal(body["documents"], &documents)
	docs := []map[string]bool{}
	for _, d := range documents {
		docs = append(docs, map[string]bool{"attackDetected": containsAny(d, attackPhrases)})
	}
	writeJSON(w, map[string]any{
		"userPromptAnalysis": map[string]bool{"attackDetected": containsAny(str(body["userPrompt"]), attackPhrases)},
		"documentsAnalysis":  docs,
	})
}
