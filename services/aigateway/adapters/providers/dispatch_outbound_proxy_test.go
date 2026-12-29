package providers

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"

	"github.com/langwatch/langwatch/services/aigateway/adapters/egress"
)

// corporateProxy tunnels every CONNECT to the server on upstreamPort and
// reports the host each one asked for.
func corporateProxy(t *testing.T, upstreamPort string) (proxyURL string, targets chan string) {
	t.Helper()
	targets = make(chan string, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targets <- r.Host
		upstream, err := net.Dial("tcp", "127.0.0.1:"+upstreamPort)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		client, buffered, err := http.NewResponseController(w).Hijack()
		if err != nil {
			_ = upstream.Close()
			return
		}
		_, _ = io.WriteString(client, "HTTP/1.1 200 Connection Established\r\n\r\n")
		egress.Pipe(client, buffered, upstream)
	}))
	t.Cleanup(srv.Close)
	return srv.URL, targets
}

// The install's own resolver knows no public name, and nothing outside
// answers a direct connection.
//
// @scenario "A provider call goes through the operator's outbound proxy"
func TestDispatchReachesAProviderThroughTheOutboundProxy(t *testing.T) {
	port, hits := loopbackProvider(t)
	proxyURL, targets := corporateProxy(t, port)
	t.Setenv("HTTPS_PROXY", proxyURL)
	t.Setenv("NO_PROXY", "")
	t.Setenv("no_proxy", "")
	router, err := NewBifrostRouter(context.Background(), BifrostOptions{
		Logger: zap.NewNop(), InitialPoolSize: 10, BlockLocalHTTPCalls: true,
		lookup: func(_ context.Context, host string) ([]netip.Addr, error) {
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		},
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	require.NoError(t, dispatchMessages(router, "http://llm.provider.test:8000"))
	assert.Equal(t, int32(1), hits.Load())
	assert.Equal(t, "llm.provider.test:8000", <-targets)
}
