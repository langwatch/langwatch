package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/pkg/clog"
)

const languageDetectionPath = "/go/evaluators/lingua/language_detection/evaluate"

func postLanguageDetection(ctx context.Context, secret, body string) *httptest.ResponseRecorder {
	router, _ := newGuardedRouter("s3cret")
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, languageDetectionPath, strings.NewReader(body))
	if secret != "" {
		req.Header.Set(InternalSecretHeader, secret)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

// @scenario "The language detection route needs the internal secret"
func TestLanguageDetection_NeedsTheInternalSecret(t *testing.T) {
	rec := postLanguageDetection(t.Context(), "", `{"data":[]}`)

	assert.Equal(t, http.StatusUnauthorized, rec.Code)
}

// @scenario "The output is in the expected language"
func TestLanguageDetection_AnswersOneResultForEachEntry(t *testing.T) {
	rec := postLanguageDetection(t.Context(), "s3cret", `{
		"data": [
			{"input": null, "output": "Votre commande arrivera demain matin avant dix heures.", "contexts": []},
			{"output": "Hi"}
		],
		"settings": {"check_for": "output_matches_language", "expected_language": "FR"},
		"env": {}
	}`)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var results []map[string]any
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &results))
	require.Len(t, results, 2)
	assert.Equal(t, "processed", results[0]["status"])
	assert.Equal(t, true, results[0]["passed"])
	assert.Equal(t, map[string]any{
		"status":  "skipped",
		"details": "Skipped because the output has less than 7 words",
	}, results[1])
}

// @scenario "Settings the evaluator does not know are refused"
func TestLanguageDetection_NamesTheSettingItCannotUse(t *testing.T) {
	for settings, message := range map[string]string{
		`{"check_for":"a private value"}`:   "check_for must be input_matches_output or output_matches_language",
		`{"check_for":7}`:                   "check_for must be input_matches_output or output_matches_language",
		`{"expected_language":"fr"}`:        "expected_language must be a supported two-letter language code in capitals, such as EN",
		`{"min_words":1e19}`:                "min_words must be a whole number, at most 2147483647",
		`{"min_words":-1e19}`:               "min_words must be a whole number, at most 2147483647",
		`{"threshold":"a private value"}`:   "threshold must be a number",
		`"a private value"`:                 "settings must be an object",
		`{"min_words":1.5,"threshold":"x"}`: "min_words must be a whole number, at most 2147483647; threshold must be a number",
	} {
		t.Run(settings, func(t *testing.T) {
			core, logs := observer.New(zap.InfoLevel)
			ctx := clog.Set(t.Context(), zap.New(core))

			rec := postLanguageDetection(ctx, "s3cret", `{"data":[{"output":"a private text"}],"settings":`+settings+`}`)

			assert.Equal(t, http.StatusBadRequest, rec.Code)
			assert.Contains(t, rec.Body.String(), message)
			assert.NotContains(t, rec.Body.String(), "a private")

			refusals := logs.FilterMessage("request_failed").All()
			require.Len(t, refusals, 1)
			assert.Equal(t, "bad_request", refusals[0].ContextMap()["code"])
			for _, entry := range logs.All() {
				assert.NotContains(t, fmt.Sprint(entry.ContextMap()), "a private")
				assert.NotContains(t, fmt.Sprint(entry.ContextMap()), message)
			}
		})
	}
}

// @scenario "A check stops when its caller leaves"
func TestLanguageDetection_StopsWhenTheCallerLeaves(t *testing.T) {
	ctx, leave := context.WithCancel(t.Context())
	leave()

	rec := postLanguageDetection(ctx, "s3cret", `{"data":[{"output":"Votre commande arrivera demain matin avant dix heures."}]}`)

	assert.Equal(t, http.StatusInternalServerError, rec.Code)
	assert.NotContains(t, rec.Body.String(), "processed")
}

// @scenario "Settings the evaluator does not know are refused"
func TestLanguageDetection_RefusesWhatItCannotRead(t *testing.T) {
	const text = "a very private sentence"
	core, logs := observer.New(zap.DebugLevel)
	ctx := clog.Set(t.Context(), zap.New(core))

	for name, body := range map[string]string{
		"unknown check":    `{"data":[{"output":"` + text + `"}],"settings":{"check_for":"sentiment"}}`,
		"unknown language": `{"data":[{"output":"` + text + `"}],"settings":{"expected_language":"XX"}}`,
		"lower-case code":  `{"data":[{"output":"` + text + `"}],"settings":{"expected_language":"fr"}}`,
		"half a word":      `{"data":[{"output":"` + text + `"}],"settings":{"min_words":1.5}}`,
		"text as number":   `{"data":[{"output":"` + text + `"}],"settings":{"threshold":"high"}}`,
		"no output":        `{"data":[{"input":"` + text + `"}]}`,
		"not JSON":         text,
	} {
		t.Run(name, func(t *testing.T) {
			rec := postLanguageDetection(ctx, "s3cret", body)

			assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			assert.NotContains(t, rec.Body.String(), text)
		})
	}
	for _, entry := range logs.All() {
		assert.NotContains(t, entry.Message, text)
		for _, field := range entry.Context {
			assert.NotContains(t, field.String, text)
		}
	}
}
