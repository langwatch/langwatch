package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// source answers one trace, once.
func source(t *testing.T) string {
	t.Helper()
	at := time.Now().Add(-time.Hour).UnixMilli()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Size  int   `json:"size"`
			After []any `json:"search_after"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		hits := []any{}
		if body.Size > 0 && body.After == nil {
			hits = append(hits, map[string]any{
				"_id": "t1", "sort": []any{at, "t1"}, "_source": map[string]any{"trace_id": "t1"},
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"hits":         map[string]any{"total": map[string]any{"value": 1}, "hits": hits},
			"aggregations": map[string]any{"oldest": map[string]any{"value": at}},
		})
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func target(t *testing.T) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"project_id":"p","max_past_days":1827,"max_traces":200,"max_body_bytes":1000000,"pagination":{"totalHits":0}}`))
	}))
	t.Cleanup(server.Close)
	return server.URL
}

type brokenPipe struct{}

func (brokenPipe) Write([]byte) (int, error) { return 0, errors.New("broken pipe") }

func TestRunAnswersAnExitCode(t *testing.T) {
	t.Setenv("LANGWATCH_API_KEY", "key")
	t.Chdir(t.TempDir())
	var out bytes.Buffer

	assert.Equal(t, 0, run(t.Context(), []string{"-h"}, &out))
	assert.Equal(t, 2, run(t.Context(), []string{"-batch", "0"}, &out))
	assert.Empty(t, out.String())

	urls := []string{"-es-url", source(t), "-langwatch-url", target(t)}
	assert.Equal(t, 0, run(t.Context(), append(urls, "-dry-run", "-json"), &out))
	var summary struct {
		DryRun bool `json:"dry_run"`
		Read   int  `json:"read"`
	}
	require.NoError(t, json.Unmarshal(out.Bytes(), &summary))
	assert.True(t, summary.DryRun)
	assert.Equal(t, 1, summary.Read)

	assert.Equal(t, 1, run(t.Context(), append(urls, "-check"), &out), "there is no import to check")
	assert.Equal(t, 1, run(t.Context(), append(urls, "-dry-run"), brokenPipe{}), "the summary was not written")
}
