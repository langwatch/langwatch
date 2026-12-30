package lambdaboot

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// hangUp closes the connection with no answer, as an emulator does when it drops a
// connection before the runtime has the event.
func hangUp(t *testing.T, w http.ResponseWriter) {
	t.Helper()
	conn, _, err := w.(http.Hijacker).Hijack()
	if err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()
}

func TestHTTPInvokeRetriesAConnectionDroppedBeforeAnyAnswer(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if calls.Add(1) == 1 {
			hangUp(t, w)
			return
		}
		_, _ = io.WriteString(w, `{"statusCode":200}`)
	}))
	defer srv.Close()
	answer, err := HTTPInvoke(srv.URL, healthEvent)
	if err != nil || answer != `{"statusCode":200}` || calls.Load() != 2 {
		t.Fatalf("answer %q, err %v, calls %d: want the second attempt's answer", answer, err, calls.Load())
	}
}

func TestHTTPInvokeNeverRetriesOnceTheAnswerStarted(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, `{"statusCode"`)
		w.(http.Flusher).Flush()
		hangUp(t, w)
	}))
	defer srv.Close()
	if _, err := HTTPInvoke(srv.URL, healthEvent); err == nil || calls.Load() != 1 {
		t.Fatalf("err %v, calls %d: a cut answer must fail once, not start the runtime again", err, calls.Load())
	}
}
