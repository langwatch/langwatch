package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/langwatch/langwatch/pkg/herr"
	"github.com/langwatch/langwatch/services/nlpgo/adapters/languagedetection"
	"github.com/langwatch/langwatch/services/nlpgo/domain"
)

// languageDetectionRequest is the body langevals takes for the same evaluator,
// so the app sends one body to either. Its other fields are not read.
type languageDetectionRequest struct {
	Data []struct {
		Input  string  `json:"input"`
		Output *string `json:"output"`
	} `json:"data"`
	Settings *languagedetection.Settings `json:"settings"`
}

// languageDetectionHandler answers one result per entry, in order. The texts
// are never logged or put in an error.
func languageDetectionHandler(w http.ResponseWriter, r *http.Request) {
	var body languageDetectionRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeHandlerError(r.Context(), w, herr.New(r.Context(), domain.ErrBadRequest, herr.M{
			"reason": "parse_body",
		}, err))
		return
	}
	settings := languagedetection.DefaultSettings()
	if body.Settings != nil {
		settings = *body.Settings
	}
	results := make([]languagedetection.Result, 0, len(body.Data))
	for _, entry := range body.Data {
		if entry.Output == nil {
			writeHandlerError(r.Context(), w, herr.New(r.Context(), domain.ErrBadRequest, herr.M{
				"reason": "missing_output",
			}, errors.New("every entry needs an output")))
			return
		}
		results = append(results, languagedetection.Check(languagedetection.Entry{
			Input:  entry.Input,
			Output: *entry.Output,
		}, settings))
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(results)
}
