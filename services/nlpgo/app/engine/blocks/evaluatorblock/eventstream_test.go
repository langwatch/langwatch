package evaluatorblock_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/evaluatorblock"
)

// newStreamServer answers the way the app does for a caller that asks for an
// event stream: keepalive comments while the judge runs, then one result event.
func newStreamServer(t *testing.T, stream string, accept *string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if accept != nil {
			*accept = r.Header.Get("Accept")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(stream))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func executeAgainst(srv *httptest.Server) (*evaluatorblock.Result, error) {
	return evaluatorblock.New(evaluatorblock.Options{}).Execute(context.Background(), evaluatorblock.Request{
		BaseURL:       srv.URL,
		APIKey:        "k",
		EvaluatorSlug: "langevals/llm_category",
		Data:          map[string]any{"input": "x"},
	})
}

// @scenario "An evaluate caller behind a proxy can ask for the answer as an event stream"
func TestExecute_StreamedAnswerAfterKeepalivesIsTheResult(t *testing.T) {
	var accept string
	srv := newStreamServer(t,
		": keepalive\n\n: keepalive\n\nevent: result\ndata: {\"status\":200,\"body\":{\"status\":\"processed\",\"label\":\"correct\"}}\n\n",
		&accept)

	res, err := executeAgainst(srv)
	if err != nil {
		t.Fatalf("Execute: %v", err)
	}
	if !strings.Contains(accept, "text/event-stream") {
		t.Errorf("Accept = %q, want it to ask for an event stream", accept)
	}
	if res.Status != "processed" || res.Label != "correct" {
		t.Errorf("result = %+v, want processed with label correct", res)
	}
}

func TestExecute_StreamedFailureStatusIsAnHTTPError(t *testing.T) {
	srv := newStreamServer(t,
		"event: result\ndata: {\"status\":503,\"body\":{\"error\":\"try again\",\"retryable\":true}}\n\n", nil)

	_, err := executeAgainst(srv)
	var httpErr *evaluatorblock.HTTPError
	if !errors.As(err, &httpErr) {
		t.Fatalf("Execute: error = %v, want *HTTPError", err)
	}
	if httpErr.StatusCode != http.StatusServiceUnavailable || !strings.Contains(httpErr.Body, "try again") {
		t.Errorf("HTTPError = %+v, want 503 with the body", httpErr)
	}
}

func TestExecute_StreamCutBeforeTheResultIsAnError(t *testing.T) {
	srv := newStreamServer(t, ": keepalive\n\n", nil)

	_, err := executeAgainst(srv)
	if err == nil || !strings.Contains(err.Error(), "without a result") {
		t.Fatalf("Execute: error = %v, want a stream ended without a result", err)
	}
}
