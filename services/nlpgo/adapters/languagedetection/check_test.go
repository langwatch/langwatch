package languagedetection

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"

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

func check(t *testing.T, entry Entry, settings Settings) Result {
	t.Helper()
	result, err := Check(t.Context(), entry, settings)
	require.NoError(t, err)
	return result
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
	result := check(t, Entry{Input: englishQuestion, Output: englishAnswer}, DefaultSettings())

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
	result := check(t, Entry{Input: hindiQuestion, Output: germanAnswer}, DefaultSettings())

	assert.Equal(t, "failed", verdictOf(result))
	assert.Equal(t, 3, *result.Score)
	assert.Equal(t, "HI", result.Label)
	assert.Equal(t, "Input and output languages do not match. Input languages detected: HI, MR. Output languages detected: DE", result.Details)
}

// @scenario "The output is in the expected language"
func TestCheck_ExpectedLanguage(t *testing.T) {
	french := settingsOf(t, `{"check_for":"output_matches_language","expected_language":"FR"}`)
	result := check(t, Entry{Input: "Hi", Output: frenchAnswer}, french)

	assert.Equal(t, "passed", verdictOf(result))
	assert.Equal(t, "FR", result.Label)
	assert.Equal(t, "Languages detected: FR", result.Details)
	raw, err := json.Marshal(result)
	require.NoError(t, err)
	assert.Contains(t, string(raw), `"raw_response":{"input":null,"output":{"FR":`)

	german := settingsOf(t, `{"check_for":"output_matches_language","expected_language":"DE"}`)
	assert.Equal(t, "failed", verdictOf(check(t, Entry{Output: frenchAnswer}, german)))

	anyLanguage := settingsOf(t, `{"check_for":"output_matches_language","expected_language":null}`)
	assert.Equal(t, "passed", verdictOf(check(t, Entry{Output: frenchAnswer}, anyLanguage)))
}

// @scenario "Both the shared language and the expected language are checked"
func TestCheck_SharedAndExpectedLanguage(t *testing.T) {
	settings := settingsOf(t, `{"expected_language":"FR"}`)
	result := check(t, Entry{Input: englishQuestion, Output: englishAnswer}, settings)

	assert.Equal(t, "failed", verdictOf(result))
	assert.Equal(t, "Input and output do not match the expected language: FR. Input languages detected: EN. Output languages detected: EN", result.Details)
}

// @scenario "A text under the minimum number of words is skipped"
func TestCheck_ShortText(t *testing.T) {
	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because the input has less than 7 words"},
		check(t, Entry{Input: "Hi", Output: englishAnswer}, DefaultSettings()))
	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because the output has less than 7 words"},
		check(t, Entry{Input: englishQuestion, Output: "Hi"}, DefaultSettings()))
	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because the output has less than 100 words"},
		check(t, Entry{Output: englishAnswer}, settingsOf(t, `{"check_for":"output_matches_language","min_words":"100"}`)))
}

// @scenario "A text in no language is skipped"
func TestCheck_NoLanguage(t *testing.T) {
	numbers := "12 34 56 78 90 11 22 33 44"

	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because no language could be detected on the output with a confidence higher than 0.25"},
		check(t, Entry{Input: englishQuestion, Output: numbers}, DefaultSettings()))
	assert.Equal(t,
		Result{Status: statusSkipped, Details: "Skipped because no language could be detected on the input with a confidence higher than 1.0"},
		skippedAsUnsure("input", settingsOf(t, `{"threshold":1}`)))
}

// @scenario "A text the first look knows nothing about gets a second look"
func TestCheck_SecondLook(t *testing.T) {
	short := check(t, Entry{Input: "मेरा रिफंड अभी तक क्यों नहीं आया?", Output: germanAnswer}, DefaultSettings())
	assert.Equal(t, "failed", verdictOf(short), short.Details)
	assert.Equal(t, "HI", short.Label)

	// Long enough that the second look also reads three-letter groups only.
	unknown := check(t, Entry{Input: englishQuestion, Output: strings.Repeat("ॻॼॾ ॿॹॺ ", 40)}, DefaultSettings())
	assert.Equal(t, "skipped", verdictOf(unknown))
}

// @scenario "Only the start of a long text is read"
func TestCheck_LongText(t *testing.T) {
	french := strings.Repeat(frenchAnswer+" ", maxReadBytes/len(frenchAnswer)+1)
	german := strings.Repeat(germanAnswer+" ", 3*maxReadBytes/len(germanAnswer))
	settings := settingsOf(t, `{"check_for":"output_matches_language"}`)

	assert.Equal(t, "DE", check(t, Entry{Output: strings.Repeat(frenchAnswer+" ", 20) + german[:maxReadBytes-1]}, settings).Label)
	assert.Equal(t, "Languages detected: FR", check(t, Entry{Output: french + german}, settings).Details)

	assert.Equal(t, "short", startOf("short"))
	cut := startOf("a" + strings.Repeat("é", maxReadBytes))
	assert.Len(t, cut, maxReadBytes-1)
	assert.True(t, utf8.ValidString(cut))

	// The minimum is still counted over the whole text.
	settings.minWords = 2 * maxReadBytes / len("words ")
	assert.Equal(t, "passed", verdictOf(check(t, Entry{Output: french + german}, settings)))
}

// endsAfter is a request context whose caller leaves after a number of looks at it.
type endsAfter struct {
	context.Context
	looks int
}

func (c *endsAfter) Err() error {
	if c.looks == 0 {
		return context.Canceled
	}
	c.looks--
	return nil
}

// @scenario "A check stops when its caller leaves"
func TestCheck_CallerLeaves(t *testing.T) {
	entry := Entry{Input: englishQuestion, Output: englishAnswer}

	for looks := range 2 {
		_, err := Check(&endsAfter{Context: t.Context(), looks: looks}, entry, DefaultSettings())
		require.ErrorIs(t, err, context.Canceled)
	}
	_, err := Check(&endsAfter{Context: t.Context(), looks: 2}, entry, DefaultSettings())
	require.NoError(t, err)
}

// manyLetterGroups is a text of three-letter words, all different. It scores low enough in every
// language to need more terms of the exponent than the other texts here, so no test before this
// one has worked them out.
func manyLetterGroups() string {
	var text strings.Builder
	for first := 'a'; first <= 'c'; first++ {
		for second := 'a'; second <= 'z'; second++ {
			for third := 'a'; third <= 'z'; third++ {
				text.WriteString(string([]rune{first, second, third, ' '}))
			}
		}
	}
	return text.String()
}

// @scenario "Long texts checked at the same time get the answer each gets alone"
func TestCheck_LongTextsAtTheSameTime(t *testing.T) {
	entry := Entry{Output: manyLetterGroups()}
	settings := settingsOf(t, `{"check_for":"output_matches_language"}`)

	got := make([]Result, 4)
	var running sync.WaitGroup
	for i := range got {
		running.Go(func() {
			result, err := Check(t.Context(), entry, settings)
			if assert.NoError(t, err) {
				got[i] = result
			}
		})
	}
	running.Wait()

	alone := check(t, entry, settings)
	require.Equal(t, statusProcessed, alone.Status)
	for _, result := range got {
		assert.Equal(t, verdictOf(alone), verdictOf(result))
		assert.Equal(t, alone.Details, result.Details)
		require.NotNil(t, result.RawResponse)
		require.Len(t, result.RawResponse.Output, len(alone.RawResponse.Output))
		for i, want := range alone.RawResponse.Output {
			assert.Equal(t, want.code, result.RawResponse.Output[i].code)
			assert.InDelta(t, want.confidence, result.RawResponse.Output[i].confidence, 1e-9, want.code)
		}
	}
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
			result, err := Check(t.Context(), Entry{Input: text.Input, Output: text.Output}, settings)
			if assert.NoError(t, err, text.ID) {
				got[i] = verdictOf(result)
			}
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
