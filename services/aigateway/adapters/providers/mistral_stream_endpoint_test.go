package providers

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// A Mistral credential with its own base URL streams through the Mistral lane
// on every route. These tests hold the lane to the address checks Bifrost's
// route applied to that URL. Spec: specs/model-providers/mistral-provider.feature

// mistralStreamRequests is one streamed call per route a Mistral stream reaches.
func mistralStreamRequests() map[string]*domain.Request {
	return map[string]*domain.Request{
		"chat":      mistralStreamRequest(),
		"responses": mistralRouteRequest(domain.RequestTypeResponses, `{"model":"mistral-5-flash","input":"hi","stream":true}`),
		"messages":  mistralRouteRequest(domain.RequestTypeMessages, `{"model":"mistral-5-flash","max_tokens":64,"messages":[{"role":"user","content":"hi"}],"stream":true}`),
	}
}

// countingMistral answers a plain stream and counts every request it gets.
func countingMistral(t *testing.T) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	hits := &atomic.Int32{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		hits.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(mistralChunk(`{"role":"assistant","content":"ok"}`) + "data: [DONE]\n\n"))
	}))
	t.Cleanup(srv.Close)
	return srv, hits
}

// drainStream reads a stream to its end and returns its error.
func drainStream(iter domain.StreamIterator) error {
	defer func() { _ = iter.Close() }()
	for iter.Next(context.Background()) {
	}
	return iter.Err()
}

// The early check sees a public address for the name; the connection resolves
// it again to loopback and must be refused.
// @scenario "A Mistral base URL gets the same address checks on every stream route"
func TestDispatchStream_MistralBaseURLRefusesLoopbackAtConnectTime(t *testing.T) {
	srv, hits := countingMistral(t)
	port := srv.URL[strings.LastIndex(srv.URL, ":")+1:]
	for route, req := range mistralStreamRequests() {
		t.Run(route, func(t *testing.T) {
			router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), BlockLocalHTTPCalls: true})
			require.NoError(t, err)
			t.Cleanup(router.Close)
			router.endpointPolicy.resolve = staticResolver("93.184.216.34")
			cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k", Extra: map[string]string{"base_url": "http://localhost:" + port + "/v1"}}

			iter, err := router.DispatchStream(context.Background(), req, cred)
			if err == nil {
				err = drainStream(iter)
			}
			require.Error(t, err)
			assert.Zero(t, hits.Load(), "the loopback listener must never see the request")
		})
	}
}

// With HTTPS required, a base URL over plain HTTP is refused before any call.
// @scenario "A Mistral base URL gets the same address checks on every stream route"
func TestDispatchStream_MistralBaseURLRequiresHTTPS(t *testing.T) {
	srv, hits := countingMistral(t)
	for route, req := range mistralStreamRequests() {
		t.Run(route, func(t *testing.T) {
			router, err := NewBifrostRouter(context.Background(), BifrostOptions{Logger: zap.NewNop(), RequireHTTPSCustomerEndpoints: true})
			require.NoError(t, err)
			t.Cleanup(router.Close)
			cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k", Extra: map[string]string{"base_url": srv.URL + "/v1"}}

			_, err = router.DispatchStream(context.Background(), req, cred)
			require.Error(t, err)
			assert.Zero(t, hits.Load(), "a plain HTTP base URL must never be called")
		})
	}
}

// A redirect from the base URL is not followed, so the API key never reaches
// a host the endpoint check did not see.
// @scenario "A Mistral base URL gets the same address checks on every stream route"
func TestDispatchStream_MistralBaseURLDoesNotFollowRedirects(t *testing.T) {
	var elsewhereAuth atomic.Value
	elsewhere, elsewhereHits := countingMistral(t)
	elsewhere.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		elsewhereHits.Add(1)
		elsewhereAuth.Store(r.Header.Get("Authorization"))
		w.WriteHeader(http.StatusTeapot)
	})
	redirecting := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Location", elsewhere.URL+"/v1/chat/completions")
		w.WriteHeader(http.StatusTemporaryRedirect)
	}))
	t.Cleanup(redirecting.Close)
	for route, req := range mistralStreamRequests() {
		t.Run(route, func(t *testing.T) {
			cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "mistral-secret-key", Extra: map[string]string{"base_url": redirecting.URL + "/v1"}}

			_, err := newTestRouter(t).DispatchStream(context.Background(), req, cred)
			require.Error(t, err, "a redirect is an answer, not a stream")
			assert.Zero(t, elsewhereHits.Load(), "the redirect target must never be called")
			assert.Nil(t, elsewhereAuth.Load())
		})
	}
}

// A bound hostname is reached at its registered address and never looked up
// in DNS, on every route a Mistral stream takes.
// @scenario "A Mistral base URL gets the same address checks on every stream route"
func TestDispatchStream_MistralBoundBaseURLIsNeverResolved(t *testing.T) {
	pe := newPrivateEndpointServer(t)
	pe.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		pe.mu.Lock()
		pe.requests = append(pe.requests, seenRequest{sni: r.TLS.ServerName, host: r.Host, path: r.URL.Path})
		pe.mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		for _, chunk := range mistralToolCallStream {
			_, _ = w.Write([]byte("data: " + chunk + "\n\n"))
		}
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	})
	var resolvedBound atomic.Int32
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger:                        zap.NewNop(),
		BlockLocalHTTPCalls:           true,
		RequireHTTPSCustomerEndpoints: true,
		privateEndpointSeam:           privateEndpointSeam{allowLoopback: true, caCertPEM: pe.caPEM},
		lookup: func(_ context.Context, host string) ([]netip.Addr, error) {
			if host == boundHost {
				resolvedBound.Add(1)
			}
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)
	cred := domain.Credential{
		ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k",
		Extra:            map[string]string{"base_url": pe.baseURL()},
		PrivateEndpoints: domain.NewPrivateEndpointSet([]domain.PrivateEndpoint{pe.binding()}),
	}
	for route, req := range mistralStreamRequests() {
		t.Run(route, func(t *testing.T) {
			before := len(pe.seen())
			iter, err := router.DispatchStream(context.Background(), req, cred)
			require.NoError(t, err)
			require.NoError(t, drainStream(iter))
			seen := pe.seen()
			require.Len(t, seen, before+1, "the call reaches the bound endpoint")
			assert.Equal(t, boundHost, seen[before].sni, "TLS is checked against the bound hostname")
			assert.Equal(t, "/v1/chat/completions", seen[before].path)
			assert.Zero(t, resolvedBound.Load(), "the bound hostname is never looked up in DNS")
		})
	}
}

// A host that accepts the connection but never completes TLS ends the stream
// open with an error instead of holding the caller.
func TestDispatchStream_MistralBaseURLBoundsTheTLSHandshake(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			t.Cleanup(func() { _ = conn.Close() })
		}
	}()
	router := newTestRouter(t)
	transport, ok := router.mistralClient.Transport.(*http.Transport)
	require.True(t, ok)
	assert.Equal(t, mistralTLSHandshakeTimeout, transport.TLSHandshakeTimeout)
	transport.TLSHandshakeTimeout = 100 * time.Millisecond
	cred := domain.Credential{ID: "m", ProviderID: domain.ProviderMistral, APIKey: "k", Extra: map[string]string{"base_url": "https://" + listener.Addr().String() + "/v1"}}

	done := make(chan error, 1)
	go func() {
		_, err := router.DispatchStream(context.Background(), mistralStreamRequest(), cred)
		done <- err
	}()
	select {
	case err := <-done:
		require.Error(t, err)
	case <-time.After(5 * time.Second):
		t.Fatal("a silent TLS handshake must end the stream open")
	}
}
