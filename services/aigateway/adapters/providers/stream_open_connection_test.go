package providers

import (
	"bytes"
	"context"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// A provider that ends its chunked body cleanly and keeps the connection open
// for the next request (HTTP keep-alive) has ended its stream: the caller's
// stream ends with it, an error when the answer was empty or cut, a success when
// its final event came, even with no [DONE] after it.
// Spec: specs/ai-gateway/streaming.feature

// keptOpenProvider answers every streamed call with a chunked body that ends
// cleanly, with no [DONE], on a connection the server keeps for reuse. ended
// holds when its last body ended, in Unix nanoseconds.
func keptOpenProvider(t *testing.T, kind earlyEnd, ended *atomic.Int64) *httptest.Server {
	t.Helper()
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() { ended.Store(time.Now().UnixNano()) }()
		contentType, head, tail := earlyEndAnswer(t, r.URL.Path)
		w.Header().Set("Content-Type", contentType)
		w.WriteHeader(http.StatusOK)
		switch kind {
		case streamEmpty:
		case streamCut:
			_, _ = w.Write(head)
		case streamWhole:
			_, _ = w.Write(head)
			_, _ = w.Write(bytes.Replace(tail, []byte("data: [DONE]\n\n"), nil, 1))
		}
		// A flush before the handler returns makes the body chunked; returning
		// then writes its last chunk and keeps the connection open.
		w.(http.Flusher).Flush()
	}))
	if os.Getenv(keptOpenTLSChildEnv) != "" {
		server.StartTLS()
	} else {
		server.Start()
	}
	t.Cleanup(server.Close)
	return server
}

// keptOpenTLSChildEnv marks the child run that serves the stand-in provider
// over TLS. Go reads SSL_CERT_FILE once per process, so the TLS cases run in a
// child started trusting the certificate every httptest TLS server shares.
const keptOpenTLSChildEnv = "LW_TEST_KEPT_OPEN_TLS_CHILD"

// runKeptOpenOverTLS runs the kept-open cases again in a child process whose
// stand-in provider answers over TLS.
func runKeptOpenOverTLS(t *testing.T) {
	probe := httptest.NewTLSServer(http.NotFoundHandler())
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: probe.Certificate().Raw})
	probe.Close()
	caFile := filepath.Join(t.TempDir(), "ca.pem")
	require.NoError(t, os.WriteFile(caFile, cert, 0o600))
	cmd := exec.Command(os.Args[0], "-test.run=^TestDispatchStream_BodyEndsOnAConnectionKeptOpen$", "-test.v") //nolint:gosec // G204: the test binary running itself
	cmd.Env = append(os.Environ(), keptOpenTLSChildEnv+"=1", "SSL_CERT_FILE="+caFile)
	out, err := cmd.CombinedOutput()
	t.Logf("child test output:\n%s", out)
	require.NoError(t, err, "the TLS cases failed")
}

func runKeptOpen(t *testing.T, lane earlyEndLane, route domain.RequestType, kind earlyEnd) earlyEndRun {
	t.Helper()
	var bodyEnded atomic.Int64
	provider := keptOpenProvider(t, kind, &bodyEnded)
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), InitialPoolSize: 10, AllowedEndpointHosts: []string{"127.0.0.1"}})
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var run earlyEndRun
	if it, err := router.DispatchStream(ctx, lane.request(route), lane.at(provider.URL)); err != nil {
		run.err = err
	} else {
		for it.Next(ctx) {
			run.frames = append(run.frames, string(it.Chunk()))
		}
		run.err, run.usage, run.opened = it.Err(), it.Usage(), true
		_ = it.Close()
	}
	run.took = time.Since(time.Unix(0, bodyEnded.Load()))
	require.NoError(t, ctx.Err(), "the stream must end when the provider's body ends, not when the caller leaves")
	closed := make(chan struct{})
	go func() { router.Close(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(2 * time.Second):
		t.Fatal("the provider connection is still held after the stream ended")
	}
	return run
}

var keptOpenLanes = []string{"OpenAI", "Gemini", "custom", "Anthropic"}

// @scenario "A stream whose body ends on a connection the provider keeps open ends with it"
func TestDispatchStream_BodyEndsOnAConnectionKeptOpen(t *testing.T) {
	if os.Getenv(keptOpenTLSChildEnv) == "" {
		t.Run("over TLS", runKeptOpenOverTLS)
	}
	for _, kind := range []earlyEnd{streamEmpty, streamCut, streamWhole} {
		for _, name := range keptOpenLanes {
			lane := earlyEndLanes()[name]
			for _, route := range earlyEndRoutes {
				t.Run(string(kind)+"/"+name+"/"+string(route), func(t *testing.T) {
					run := runKeptOpen(t, lane, route, kind)
					// Well inside the 5 s the caller waits on main; a race build runs
					// the first call's setup several times slower than a release one.
					assert.Less(t, run.took, 3*time.Second, "the stream ends with the provider's body")
					if kind == streamWhole {
						require.NoError(t, run.err)
						require.NotEmpty(t, run.frames)
						return
					}
					require.Error(t, run.err, "an empty or cut stream must not read as whole: %v", run.frames)
					upstream := run.upstream(t)
					assert.Equal(t, http.StatusBadGateway, upstream.StatusCode)
					assert.Contains(t, []string{streamEndedEarlyMessage, streamEmptyMessage}, upstream.Message, "the error of a stream that ended too early")
				})
			}
		}
	}
}

// framedCutProvider states a Content-Length, sends the events before the final
// one and closes the connection before the stated length.
func framedCutProvider(t *testing.T) *httptest.Server {
	t.Helper()
	return framedCut(t, true)
}

// framedCut is framedCutProvider, with or without the events before the cut.
func framedCut(t *testing.T, events bool) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		contentType, head, _ := earlyEndAnswer(t, r.URL.Path)
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("Content-Length", "100000")
		w.WriteHeader(http.StatusOK)
		if events {
			_, _ = w.Write(head)
		}
		w.(http.Flusher).Flush()
		if conn, _, err := w.(http.Hijacker).Hijack(); err == nil {
			_ = conn.Close()
		}
	}))
	t.Cleanup(server.Close)
	return server
}

// A body cut before its stated length is the same early end as a chunked one.
// @scenario "A stream the provider cuts off halfway ends with an error"
func TestDispatchStream_BodyCutBeforeItsLengthEndsWithTheEarlyEndError(t *testing.T) {
	for _, name := range keptOpenLanes {
		lane := earlyEndLanes()[name]
		for _, route := range earlyEndRoutes {
			t.Run(name+"/"+string(route), func(t *testing.T) {
				provider := framedCutProvider(t)
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				it, err := newLocalRouter(t).DispatchStream(ctx, lane.request(route), lane.at(provider.URL))
				require.NoError(t, err)
				t.Cleanup(func() { _ = it.Close() })
				var frames int
				for it.Next(ctx) {
					frames++
				}
				require.NoError(t, ctx.Err())
				assert.Positive(t, frames, "the events before the cut reach the caller")
				var upstream *domain.UpstreamError
				require.ErrorAs(t, it.Err(), &upstream)
				assert.Equal(t, http.StatusBadGateway, upstream.StatusCode)
				assert.Equal(t, streamEndedEarlyMessage, upstream.Message)
			})
		}
	}
}

// A Gemini-native passthrough is forwarded unjudged: a body cut before its
// stated length stays the provider's own error, never a success.
// @scenario "A stream that ends with its final event is unchanged"
func TestPassthroughStream_GeminiNativeBodyCutStaysAnError(t *testing.T) {
	provider := framedCutProvider(t)
	lane := earlyEndLanes()["Gemini"]
	req := &domain.Request{
		Type: domain.RequestTypePassthrough, Model: lane.model,
		Body:        []byte(`{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}`),
		Resolved:    &domain.ResolvedModel{ProviderID: lane.cred.ProviderID, ModelID: lane.model},
		Passthrough: domain.PassthroughRequest{Method: http.MethodPost, Path: "/v1beta/models/" + lane.model + ":streamGenerateContent", RawQuery: "alt=sse", Stream: true},
	}
	it, err := newLocalRouter(t).DispatchStream(context.Background(), req, lane.at(provider.URL))
	require.NoError(t, err)
	t.Cleanup(func() { _ = it.Close() })
	err = drainRaw(t, it)
	require.Error(t, err, "a cut passthrough must not read as a whole answer")
	assert.NotContains(t, err.Error(), streamEndedEarlyMessage, "an unjudged stream keeps the provider's own error")
}

// A body cut before its first event is an empty stream, whatever its framing.
// @scenario "A stream the provider closes without one event ends with an error"
func TestDispatchStream_BodyCutBeforeItsFirstEventIsAnEmptyStream(t *testing.T) {
	for _, name := range keptOpenLanes {
		lane := earlyEndLanes()[name]
		for _, route := range earlyEndRoutes {
			t.Run(name+"/"+string(route), func(t *testing.T) {
				provider := framedCut(t, false)
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				it, err := newLocalRouter(t).DispatchStream(ctx, lane.request(route), lane.at(provider.URL))
				if err == nil {
					t.Cleanup(func() { _ = it.Close() })
					for it.Next(ctx) {
					}
					err = it.Err()
				}
				require.NoError(t, ctx.Err())
				var upstream *domain.UpstreamError
				require.ErrorAs(t, err, &upstream)
				assert.Equal(t, http.StatusBadGateway, upstream.StatusCode)
				assert.Contains(t, []string{streamEmptyMessage, streamEndedEarlyMessage}, upstream.Message)
			})
		}
	}
}
