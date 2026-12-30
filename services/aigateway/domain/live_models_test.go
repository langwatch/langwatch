package domain

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestReadLiveModels(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		event  string
		models LiveModels
	}{
		"no model":           {`{"type":"session.input_audio.append","audio":"bW9kZWw="}`, LiveModels{}},
		"session model":      {`{"session":{"model":" gpt-live-1 "}}`, LiveModels{Session: "gpt-live-1"}},
		"delegated model":    {`{"session":{"delegation":{"responses":{"model":"gpt-5.5"}}}}`, LiveModels{Delegated: []string{"gpt-5.5"}}},
		"response model":     {`{"response":{"model":"gpt-5.5"}}`, LiveModels{Delegated: []string{"gpt-5.5"}}},
		"not text":           {`{"session":{"model":{"id":"x"}}}`, LiveModels{Session: `{"id":"x"}`}},
		"null":               {`{"session":{"model":null,"delegation":null}}`, LiveModels{}},
		"settings no object": {`{"session":["model"],"response":"model"}`, LiveModels{}},
		"tool schema":        {`{"session":{"delegation":{"responses":{"tools":[{"parameters":{"properties":{"model":{}}}}]}}}}`, LiveModels{}},
	} {
		models, problem := ReadLiveModels([]byte(tc.event))
		assert.Empty(t, problem, name)
		assert.Equal(t, tc.models, models, name)
	}
	for _, event := range []string{`["model"]`, `{"model":`, `{"model":"a"} {}`} {
		_, problem := ReadLiveModels([]byte(event))
		assert.NotEmpty(t, problem, event)
	}
}
