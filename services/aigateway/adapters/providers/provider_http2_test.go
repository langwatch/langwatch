package providers

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// @scenario "Direct provider HTTP/2 connections all have bounded health checks"
func TestDirectProviderHTTP2HealthChecks(t *testing.T) {
	constructors := map[string]func(customerEndpointPolicy) *http.Client{
		"Bedrock":         newBedrockHTTPClient,
		"Codex":           newCodexClient,
		"LangWatch":       newLangWatchClient,
		"Voyage":          newVoyageClient,
		"System One":      newSystemOneClient,
		"Hosted provider": newHostedProviderClient,
	}
	for name, constructor := range constructors {
		t.Run(name, func(t *testing.T) {
			transport := constructor(customerEndpointPolicy{}).Transport.(*http.Transport)
			require.True(t, transport.ForceAttemptHTTP2)
			require.NotNil(t, transport.HTTP2)
			assert.Positive(t, transport.HTTP2.SendPingTimeout)
			assert.Positive(t, transport.HTTP2.PingTimeout)
			assert.LessOrEqual(t, transport.HTTP2.SendPingTimeout+transport.HTTP2.PingTimeout, 30*time.Second)
		})
	}
}

// blackholeConnection lets an established TLS connection silently lose outbound
// packets, without sending either a FIN or a reset to the HTTP transport.
type blackholeConnection struct {
	net.Conn
	drop   atomic.Bool
	closed chan struct{}
	once   sync.Once
}

func (c *blackholeConnection) Write(data []byte) (int, error) {
	if c.drop.Load() {
		return len(data), nil
	}
	return c.Conn.Write(data)
}

func (c *blackholeConnection) Close() error {
	c.once.Do(func() { close(c.closed) })
	return c.Conn.Close()
}

// @scenario "A dead HTTP/2 provider connection is discarded without losing healthy connection reuse"
func TestProviderHTTP2RecoversFromBlackholedConnection(t *testing.T) {
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, "ok")
	}))
	server.EnableHTTP2 = true
	server.StartTLS()
	t.Cleanup(server.Close)

	client := newBedrockHTTPClient(customerEndpointPolicy{})
	transport := client.Transport.(*http.Transport)
	t.Cleanup(transport.CloseIdleConnections)
	transport.TLSClientConfig = server.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	// Compress the configured health-check intervals for a deterministic test.
	// Leave an unconfigured transport unchanged so the test fails on old code.
	if transport.HTTP2 != nil {
		transport.HTTP2.SendPingTimeout = 50 * time.Millisecond
		transport.HTTP2.PingTimeout = 100 * time.Millisecond
	}

	var dials atomic.Int32
	first := make(chan *blackholeConnection, 1)
	transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := (&net.Dialer{}).DialContext(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		if dials.Add(1) == 1 {
			blackhole := &blackholeConnection{Conn: conn, closed: make(chan struct{})}
			first <- blackhole
			return blackhole, nil
		}
		return conn, nil
	}

	get := func() {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL, nil)
		require.NoError(t, err)
		response, err := client.Do(request)
		require.NoError(t, err)
		defer response.Body.Close()
		body, err := io.ReadAll(response.Body)
		require.NoError(t, err)
		assert.Equal(t, http.StatusOK, response.StatusCode)
		assert.Equal(t, 2, response.ProtoMajor)
		assert.Equal(t, "ok", string(body))
	}
	get()
	get()
	require.EqualValues(t, 1, dials.Load(), "healthy requests should reuse the connection")

	connection := <-first
	connection.drop.Store(true)
	select {
	case <-connection.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("HTTP/2 transport did not close the blackholed connection")
	}
	get()
	require.EqualValues(t, 2, dials.Load(), "the next request must use a fresh connection")
}
