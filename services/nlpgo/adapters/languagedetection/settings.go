package languagedetection

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"

	lingua "github.com/pemistahl/lingua-go"
)

const (
	// inputMatchesOutput passes when the input and the output share a language.
	inputMatchesOutput = "input_matches_output"
	// outputMatchesLanguage passes when the output is in the expected language.
	outputMatchesLanguage = "output_matches_language"

	defaultMinWords  = 7
	defaultThreshold = 0.25
)

// Settings are the evaluator's stored settings, read as langevals reads them.
type Settings struct {
	checkFor         string
	expectedLanguage string
	minWords         int
	threshold        float64
}

// SettingsError says which stored settings cannot be used, and why. Its text
// names the settings only, never a value or a checked text, so it can be shown.
type SettingsError struct {
	problems []string
}

func (e *SettingsError) Error() string {
	return strings.Join(e.problems, "; ")
}

// UnmarshalJSON fills in the defaults of what is absent or null and refuses a
// value the evaluator does not know, as langevals does.
func (s *Settings) UnmarshalJSON(raw []byte) error {
	var stored struct {
		CheckFor         json.RawMessage `json:"check_for"`
		ExpectedLanguage json.RawMessage `json:"expected_language"`
		MinWords         json.RawMessage `json:"min_words"`
		Threshold        json.RawMessage `json:"threshold"`
	}
	if json.Unmarshal(raw, &stored) != nil {
		return &SettingsError{problems: []string{"settings must be an object"}}
	}
	*s = DefaultSettings()
	var problems []string
	for _, setting := range []struct {
		stored json.RawMessage
		read   func(json.RawMessage) string
	}{
		{stored.CheckFor, s.readCheckFor},
		{stored.ExpectedLanguage, s.readExpectedLanguage},
		{stored.MinWords, s.readMinWords},
		{stored.Threshold, s.readThreshold},
	} {
		if len(setting.stored) == 0 || string(setting.stored) == "null" {
			continue
		}
		if problem := setting.read(setting.stored); problem != "" {
			problems = append(problems, problem)
		}
	}
	if len(problems) > 0 {
		return &SettingsError{problems: problems}
	}
	return nil
}

// Each reader takes one stored setting and answers what is wrong with it, or "".

func (s *Settings) readCheckFor(stored json.RawMessage) string {
	var checkFor string
	if json.Unmarshal(stored, &checkFor) != nil || (checkFor != inputMatchesOutput && checkFor != outputMatchesLanguage) {
		return fmt.Sprintf("check_for must be %s or %s", inputMatchesOutput, outputMatchesLanguage)
	}
	s.checkFor = checkFor
	return ""
}

func (s *Settings) readExpectedLanguage(stored json.RawMessage) string {
	var code string
	if json.Unmarshal(stored, &code) != nil || !isKnownLanguage(code) {
		return "expected_language must be a supported two-letter language code in capitals, such as EN"
	}
	s.expectedLanguage = code
	return ""
}

func (s *Settings) readMinWords(stored json.RawMessage) string {
	words, ok := numberOf(stored)
	if !ok || words != math.Trunc(words) || math.Abs(words) > math.MaxInt32 {
		return fmt.Sprintf("min_words must be a whole number, at most %d", math.MaxInt32)
	}
	s.minWords = int(words)
	return ""
}

func (s *Settings) readThreshold(stored json.RawMessage) string {
	threshold, ok := numberOf(stored)
	if !ok {
		return "threshold must be a number"
	}
	s.threshold = threshold
	return ""
}

// numberOf also reads a number stored as text, as langevals does.
func numberOf(stored json.RawMessage) (float64, bool) {
	var number json.Number
	if json.Unmarshal(stored, &number) != nil {
		return 0, false
	}
	value, err := number.Float64()
	return value, err == nil
}

// DefaultSettings are the settings of an evaluator that stored none.
func DefaultSettings() Settings {
	return Settings{checkFor: inputMatchesOutput, minWords: defaultMinWords, threshold: defaultThreshold}
}

func isKnownLanguage(code string) bool {
	if code != strings.ToUpper(code) {
		return false
	}
	return lingua.GetLanguageFromIsoCode639_1(lingua.GetIsoCode639_1FromValue(code)) != lingua.Unknown
}
