// Package languagedetection runs the "lingua/language_detection" evaluator in
// process, with the settings, results and messages langevals gives (ADR-281).
package languagedetection

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	lingua "github.com/pemistahl/lingua-go"
)

const (
	statusProcessed = "processed"
	statusSkipped   = "skipped"

	// maxReadBytes is how much of a text's start is read for its language. It
	// bounds the CPU one long text can take (ADR-281).
	maxReadBytes = 100_000
)

// Entry is one pair of texts to check.
type Entry struct {
	Input  string `json:"input"`
	Output string `json:"output"`
}

// Result is one entry's answer, in the shape langevals answers with. A skipped
// result carries a status and details only.
type Result struct {
	Status      string       `json:"status"`
	Score       *int         `json:"score,omitempty"`
	Passed      *bool        `json:"passed,omitempty"`
	Label       string       `json:"label,omitempty"`
	Details     string       `json:"details"`
	RawResponse *RawResponse `json:"raw_response,omitempty"`
}

// RawResponse lists the languages found in each text. Input is null when only
// the output was checked.
type RawResponse struct {
	Input  languages `json:"input"`
	Output languages `json:"output"`
}

type language struct {
	code       string
	confidence float64
}

// languages are the languages found in one text, the likeliest first.
type languages []language

// MarshalJSON writes an object of code to confidence that keeps the order.
func (l languages) MarshalJSON() ([]byte, error) {
	if l == nil {
		return []byte("null"), nil
	}
	var out bytes.Buffer
	out.WriteByte('{')
	for i, found := range l {
		if i > 0 {
			out.WriteByte(',')
		}
		confidence, err := json.Marshal(found.confidence)
		if err != nil {
			return nil, err
		}
		fmt.Fprintf(&out, "%q:%s", found.code, confidence)
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

func (l languages) has(code string) bool {
	for _, found := range l {
		if found.code == code {
			return true
		}
	}
	return false
}

func (l languages) String() string {
	codes := make([]string, len(l))
	for i, found := range l {
		codes[i] = found.code
	}
	return strings.Join(codes, ", ")
}

// detector is built on the first check: its models take about half a second of
// CPU to load, which a process that never runs this evaluator does not pay.
var detector = sync.OnceValue(func() lingua.LanguageDetector {
	return lingua.NewLanguageDetectorBuilder().
		FromAllLanguages().
		WithPreloadedLanguageModels().
		WithLowAccuracyMode().
		Build()
})

// Check answers whether the entry's texts are in the languages the settings ask
// for. It stops before the next text once ctx is done, and returns its error.
func Check(ctx context.Context, entry Entry, settings Settings) (Result, error) {
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	comparesInput := settings.checkFor == inputMatchesOutput
	if comparesInput && countWords(entry.Input) < settings.minWords {
		return skippedAsTooShort("input", settings), nil
	}
	if countWords(entry.Output) < settings.minWords {
		return skippedAsTooShort("output", settings), nil
	}

	output := detect(entry.Output, settings.threshold)
	if len(output) == 0 {
		return skippedAsUnsure("output", settings), nil
	}
	if !comparesInput {
		return processed(verdict{
			score:   len(output),
			passed:  settings.expectedLanguage == "" || output.has(settings.expectedLanguage),
			label:   output[0].code,
			details: "Languages detected: " + output.String(),
			raw:     RawResponse{Output: output},
		}), nil
	}

	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	input := detect(entry.Input, settings.threshold)
	if len(input) == 0 {
		return skippedAsUnsure("input", settings), nil
	}
	return compare(input, output, settings.expectedLanguage), nil
}

func compare(input, output languages, expected string) Result {
	shared := 0
	for _, found := range output {
		if input.has(found.code) {
			shared++
		}
	}
	passed, reason := shared > 0, ""
	if !passed {
		reason = "Input and output languages do not match. "
	}
	if expected != "" {
		passed = passed && output.has(expected)
		if !passed {
			reason = "Input and output do not match the expected language: " + expected + ". "
		}
	}
	return processed(verdict{
		score:   len(input) + len(output) - shared,
		passed:  passed,
		label:   input[0].code,
		details: fmt.Sprintf("%sInput languages detected: %s. Output languages detected: %s", reason, input, output),
		raw:     RawResponse{Input: input, Output: output},
	})
}

func detect(text string, threshold float64) languages {
	var found languages
	for _, value := range detector().ComputeLanguageConfidenceValues(startOf(text)) {
		if value.Value() > threshold {
			found = append(found, language{
				code:       value.Language().IsoCode639_1().String(),
				confidence: value.Value(),
			})
		}
	}
	return found
}

// startOf cuts a long text to what is read of it, never inside a character.
func startOf(text string) string {
	if len(text) <= maxReadBytes {
		return text
	}
	end := maxReadBytes
	for end > 0 && !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end]
}

// countWords also counts bytes, for the languages that put no spaces between words.
func countWords(text string) int {
	return max(strings.Count(text, " ")+1, len(text)/5)
}

type verdict struct {
	score   int
	passed  bool
	label   string
	details string
	raw     RawResponse
}

func processed(v verdict) Result {
	return Result{
		Status:      statusProcessed,
		Score:       &v.score,
		Passed:      &v.passed,
		Label:       v.label,
		Details:     v.details,
		RawResponse: &v.raw,
	}
}

func skippedAsTooShort(field string, settings Settings) Result {
	return Result{
		Status:  statusSkipped,
		Details: fmt.Sprintf("Skipped because the %s has less than %d words", field, settings.minWords),
	}
}

func skippedAsUnsure(field string, settings Settings) Result {
	return Result{
		Status: statusSkipped,
		Details: fmt.Sprintf("Skipped because no language could be detected on the %s with a confidence higher than %s",
			field, formatDecimal(settings.threshold)),
	}
}

// formatDecimal always shows a decimal point, as langevals' messages do.
func formatDecimal(value float64) string {
	text := strconv.FormatFloat(value, 'g', -1, 64)
	if strings.ContainsAny(text, ".e") {
		return text
	}
	return text + ".0"
}
