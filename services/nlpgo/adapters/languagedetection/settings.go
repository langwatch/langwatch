package languagedetection

import (
	"encoding/json"
	"errors"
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

// UnmarshalJSON fills in the defaults of what is absent or null and refuses a
// value the evaluator does not know, as langevals does.
func (s *Settings) UnmarshalJSON(raw []byte) error {
	var stored struct {
		CheckFor         *string      `json:"check_for"`
		ExpectedLanguage *string      `json:"expected_language"`
		MinWords         *json.Number `json:"min_words"`
		Threshold        *json.Number `json:"threshold"`
	}
	if err := json.Unmarshal(raw, &stored); err != nil {
		return err
	}
	*s = DefaultSettings()
	return errors.Join(
		s.readCheckFor(stored.CheckFor),
		s.readExpectedLanguage(stored.ExpectedLanguage),
		s.readMinWords(stored.MinWords),
		s.readThreshold(stored.Threshold),
	)
}

func (s *Settings) readCheckFor(stored *string) error {
	if stored == nil {
		return nil
	}
	if *stored != inputMatchesOutput && *stored != outputMatchesLanguage {
		return fmt.Errorf("check_for must be %q or %q", inputMatchesOutput, outputMatchesLanguage)
	}
	s.checkFor = *stored
	return nil
}

func (s *Settings) readExpectedLanguage(stored *string) error {
	if stored == nil {
		return nil
	}
	if !isKnownLanguage(*stored) {
		return errors.New("expected_language is not a supported language code")
	}
	s.expectedLanguage = *stored
	return nil
}

func (s *Settings) readMinWords(stored *json.Number) error {
	if stored == nil {
		return nil
	}
	words, err := stored.Float64()
	if err != nil || words != math.Trunc(words) {
		return errors.New("min_words must be a whole number")
	}
	s.minWords = int(words)
	return nil
}

func (s *Settings) readThreshold(stored *json.Number) error {
	if stored == nil {
		return nil
	}
	threshold, err := stored.Float64()
	if err != nil {
		return errors.New("threshold must be a number")
	}
	s.threshold = threshold
	return nil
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
