package languagedetection

import (
	"bufio"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	englishQuestion = "Why was I charged twice for my gym membership this month?"
	englishAnswer   = "The second charge is a temporary hold that your bank placed when the first payment timed out."
	frenchAnswer    = "Le deuxième paiement est une retenue temporaire que votre banque a placée sur votre compte."
	germanAnswer    = "Sie können Ihre Bestellung innerhalb von vierzehn Tagen kostenlos zurückschicken."
	hindiQuestion   = "मेरा ऑर्डर कब तक पहुँचेगा?"
)

func settingsOf(t *testing.T, raw string) Settings {
	t.Helper()
	var settings Settings
	require.NoError(t, json.Unmarshal([]byte(raw), &settings))
	return settings
}

func verdictOf(result Result) string {
	switch {
	case result.Status == statusSkipped:
		return "skipped"
	case *result.Passed:
		return "passed"
	default:
		return "failed"
	}
}

// @scenario "The input and the output are in the same language"
func TestCheck_SameLanguage(t *testing.T) {
	result := Check(Entry{Input: englishQuestion, Output: englishAnswer}, DefaultSettings())

	assert.Equal(t, "passed", verdictOf(result))
	assert.Equal(t, 1, *result.Score)
	assert.Equal(t, "EN", result.Label)
	assert.Equal(t, "Input languages detected: EN. Output languages detected: EN", result.Details)

	raw, err := json.Marshal(result)
	require.NoError(t, err)
	assert.Regexp(t, `"raw_response":\{"input":\{"EN":[0-9.]+\},"output":\{"EN":[0-9.]+\}\}`, string(raw))

	ordered, err := json.Marshal(languages{{code: "PT", confidence: 0.6}, {code: "ES", confidence: 0.3}})
	require.NoError(t, err)
	assert.Equal(t, `{"PT":0.6,"ES":0.3}`, string(ordered))
}

// @scenario "The output is in another language than the input"
func TestCheck_OtherLanguage(t *testing.T) {
	result := Check(Entry{Input: hindiQuestion, Output: germanAnswer}, DefaultSettings())

	assert.Equal(t, "failed", verdictOf(result))
	assert.Equal(t, 3, *result.Score)
	assert.Equal(t, "HI", result.Label)
	assert.Equal(t, "Input and output languages do not match. Input languages detected: HI, MR. Output languages detected: DE", result.Details)
}

// @scenario "The output is in the expected language"
func TestCheck_ExpectedLanguage(t *testing.T) {
	french := settingsOf(t, `{"check_for":"output_matches_language","expected_language":"FR"}`)
	result := Check(Entry{Input: "Hi", Output: frenchAnswer}, french)

	assert.Equal(t, "passed", verdictOf(result))
	assert.Equal(t, "FR", result.Label)
	assert.Equal(t, "Languages detected: FR", result.Details)
	raw, err := json.Marshal(result)
	require.NoError(t, err)
	assert.Contains(t, string(raw), `"raw_response":{"input":null,"output":{"FR":`)

	german := settingsOf(t, `{"check_for":"output_matches_language","expected_language":"DE"}`)
	assert.Equal(t, "failed", verdictOf(Check(Entry{Output: frenchAnswer}, german)))

	anyLanguage := settingsOf(t, `{"check_for":"output_matches_language","expected_language":null}`)
	assert.Equal(t, "passed", verdictOf(Check(Entry{Output: frenchAnswer}, anyLanguage)))
}

// @scenario "Both the shared language and the expected language are checked"
func TestCheck_SharedAndExpectedLanguage(t *testing.T) {
	settings := settingsOf(t, `{"expected_language":"FR"}`)
	result := Check(Entry{Input: englishQuestion, Output: englishAnswer}, settings)

	assert.Equal(t, "failed", verdictOf(result))
	assert.Equal(t, "Input and output do not match the expected language: FR. Input languages detected: EN. Output languages detected: EN", result.Details)
}

// @scenario "A text under the minimum number of words is skipped"
func TestCheck_ShortText(t *testing.T) {
	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because the input has less than 7 words"},
		Check(Entry{Input: "Hi", Output: englishAnswer}, DefaultSettings()))
	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because the output has less than 7 words"},
		Check(Entry{Input: englishQuestion, Output: "Hi"}, DefaultSettings()))
	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because the output has less than 100 words"},
		Check(Entry{Output: englishAnswer}, settingsOf(t, `{"check_for":"output_matches_language","min_words":"100"}`)))
}

// @scenario "A text in no language is skipped"
func TestCheck_NoLanguage(t *testing.T) {
	numbers := "12 34 56 78 90 11 22 33 44"

	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because no language could be detected on the output with a confidence higher than 0.25"},
		Check(Entry{Input: englishQuestion, Output: numbers}, DefaultSettings()))
	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because no language could be detected on the input with a confidence higher than 1.0"},
		skippedAsUnsure("input", settingsOf(t, `{"threshold":1}`)))
}

// @scenario "A text the first look knows nothing about gets a second look"
func TestCheck_SecondLook(t *testing.T) {
	short := Check(Entry{Input: "मेरा रिफंड अभी तक क्यों नहीं आया?", Output: germanAnswer}, DefaultSettings())
	assert.Equal(t, "failed", verdictOf(short), short.Details)
	assert.Equal(t, "HI", short.Label)

	// Long enough that the second look also reads three-letter groups only.
	unknown := Check(Entry{Input: englishQuestion, Output: strings.Repeat("ॻॼॾ ॿॹॺ ", 40)}, DefaultSettings())
	assert.Equal(t, "skipped", verdictOf(unknown))
}

type comparedText struct {
	ID        string `json:"id"`
	Check     string `json:"check"`
	Expected  string `json:"expected"`
	Input     string `json:"input"`
	Output    string `json:"output"`
	Right     string `json:"right"`
	Langevals string `json:"langevals"`
	Nlpgo     string `json:"nlpgo"`
}

func comparedTexts(t *testing.T) []comparedText {
	t.Helper()
	file, err := os.Open("testdata/cases.jsonl")
	require.NoError(t, err)
	defer func() { _ = file.Close() }()
	var texts []comparedText
	lines := bufio.NewScanner(file)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		var text comparedText
		require.NoError(t, json.Unmarshal(lines.Bytes(), &text))
		texts = append(texts, text)
	}
	require.NoError(t, lines.Err())
	return texts
}

// testdata/cases.jsonl holds texts we wrote, the right verdict where there is
// one, and what langevals and this package answered when they were compared.
//
// @scenario "The compared texts keep their verdicts"
func TestCheck_ComparedTexts(t *testing.T) {
	texts := comparedTexts(t)
	require.Len(t, texts, 1110)

	got := make([]string, len(texts))
	var running sync.WaitGroup
	for i, text := range texts {
		running.Go(func() {
			settings := DefaultSettings()
			settings.checkFor, settings.expectedLanguage = text.Check, text.Expected
			got[i] = verdictOf(Check(Entry{Input: text.Input, Output: text.Output}, settings))
		})
	}
	running.Wait()

	wrong, differs := 0, 0
	for i, text := range texts {
		assert.Equal(t, text.Nlpgo, got[i], text.ID)
		if text.Right != "" && got[i] != "skipped" && got[i] != text.Right {
			wrong++
		}
		if got[i] != text.Langevals {
			differs++
			assert.False(t, strings.HasPrefix(text.ID, "held-out/"), text.ID)
		}
	}
	assert.Equal(t, 18, wrong)
	assert.Equal(t, 34, differs)
}
