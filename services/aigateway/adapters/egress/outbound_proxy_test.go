package egress

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
	"golang.org/x/net/http/httpproxy"
)

// closedNetworkLookup answers for internal names only, as a closed network's resolver does.
func closedNetworkLookup(_ context.Context, host string) ([]netip.Addr, error) {
	known := map[string]string{
		"api.provider.test":  "93.184.216.34",
		"llm.corp.test":      "10.0.0.5",
		"rebound.corp.test":  "127.0.0.1",
		"disguised.test":     "169.254.169.254",
		"direct.partner.dev": "93.184.216.35",
	}
	if address, ok := known[host]; ok {
		return []netip.Addr{netip.MustParseAddr(address)}, nil
	}
	return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
}

func proxiedDialer(t *testing.T, blockLocal bool, proxyURL string) Dialer {
	t.Helper()
	proxy, ignored := newOutboundProxy(&httpproxy.Config{HTTPSProxy: proxyURL, NoProxy: "direct.partner.dev"})
	require.Empty(t, ignored)
	policy := NewPolicy(blockLocal, nil).WithLookup(closedNetworkLookup).WithOutboundProxy(proxy)
	return policy.Dialer(300 * time.Millisecond)
}

func TestADialerWithoutATimeoutConnects(t *testing.T) {
	address, _ := echoListener(t)

	conn, err := NewPolicy(false, nil).Dialer(0).DialContext(t.Context(), "tcp", address)

	require.NoError(t, err)
	_ = conn.Close()

	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(proxy.Close)
	conn, err = proxiedDialer(t, true, proxy.URL).policy.Dialer(0).DialContext(t.Context(), "tcp", "api.provider.test:443")

	require.NoError(t, err)
	_ = conn.Close()
}

// @scenario "A provider call goes through the operator's outbound proxy"
func TestADialTakesTheProxyOnlyForWhatIsOutside(t *testing.T) {
	for target, viaProxy := range map[string]bool{
		"api.provider.test:443":   true,
		"api.provider.test:80":    true,
		"unknown.elsewhere:443":   true,
		"llm.corp.test:4000":      false,
		"localhost:11434":         false,
		"127.0.0.1.:11434":        false,
		"llm.corp.test.:4000":     false,
		"direct.partner.dev:443":  false,
		"Direct.Partner.dev.:443": false,
	} {
		proxyURL, _, err := proxiedDialer(t, false, "http://proxy.corp.test:3128").proxyForDial(t.Context(), target)
		require.NoError(t, err, target)
		assert.Equal(t, viaProxy, proxyURL != nil, target)
	}
}

// The name has a public address too, and answers with that one alone when it
// is asked again.
//
// @scenario "A provider call goes through the operator's outbound proxy"
func TestADirectDialUsesThePrivateAddressItJudged(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(server.Close)
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	require.NoError(t, err)
	proxy, _ := newOutboundProxy(&httpproxy.Config{HTTPSProxy: "http://127.0.0.1:1"})
	var lookups int
	policy := NewPolicy(true, []string{"llm.corp.test"}).WithOutboundProxy(proxy).WithLookup(
		func(context.Context, string) ([]netip.Addr, error) {
			lookups++
			addrs := []netip.Addr{netip.MustParseAddr("93.184.216.34"), netip.MustParseAddr("127.0.0.1")}
			return addrs[:min(len(addrs), 3-lookups)], nil
		})

	conn, err := policy.Dialer(time.Second).DialContext(t.Context(), "tcp", "llm.corp.test:"+port)

	require.NoError(t, err)
	assert.Equal(t, server.Listener.Addr().String(), conn.RemoteAddr().String())
	_ = conn.Close()
	assert.Equal(t, 1, lookups)
}

// @scenario "An outbound proxy opens no refused address"
func TestAProxyLiftsNoRefusal(t *testing.T) {
	for target, blockLocal := range map[string]bool{
		"llm.corp.test:4000":           true,
		"10.0.0.5:443":                 true,
		"rebound.corp.test:443":        false,
		"disguised.test:443":           false,
		"169.254.169.254:80":           false,
		"metadata.google.internal:80":  false,
		"metadata.google.internal.:80": false,
		"2130706433:443":               false,
		"0x7f000001:443":               false,
		"0251.0376.0251.0376:80":       false,
		"127.1:443":                    false,
		"0xa9.0xfe.0xa9.0xfe:80":       false,
		"127.0.0.0x1.:443":             false,
	} {
		var asked bool
		proxy := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked = true }))
		_, err := proxiedDialer(t, blockLocal, proxy.URL).DialContext(t.Context(), "tcp", target)
		proxy.Close()

		require.ErrorIs(t, err, ErrBlocked, target)
		assert.False(t, asked, target)
	}
}

func TestANameIsNoNumericHost(t *testing.T) {
	for _, host := range []string{"api.provider.test", "10.0.0.5", "::1", "gpt4", "0xcafe.example", "llm-1", "v2.api0x1"} {
		assert.False(t, IsNumericHost(host), host)
	}
}

// @scenario "A failed lookup sends the call to the proxy and is logged"
func TestAFailedLookupGoesToTheProxyAndIsLogged(t *testing.T) {
	for reason, logged := range map[string]int{"no such host": 0, "server misbehaving": 1} {
		core, logs := observer.New(zap.WarnLevel)
		proxy, _ := newOutboundProxy(&httpproxy.Config{HTTPSProxy: "http://proxy.corp.test:3128"})
		proxy.logger = zap.New(core)
		policy := NewPolicy(true, nil).WithOutboundProxy(proxy).WithLookup(
			func(_ context.Context, host string) ([]netip.Addr, error) {
				return nil, &net.DNSError{Err: reason, Name: host, IsNotFound: logged == 0}
			})

		proxyURL, _, err := policy.Dialer(time.Second).proxyForDial(t.Context(), "api.provider.test:443")

		require.NoError(t, err, reason)
		assert.NotNil(t, proxyURL, reason)
		assert.Equal(t, logged, logs.FilterMessage("outbound_proxy_lookup_failed").Len(), reason)
	}
}

func TestTheDialTimeoutCoversTheLookup(t *testing.T) {
	proxy, _ := newOutboundProxy(&httpproxy.Config{HTTPSProxy: "http://127.0.0.1:1"})
	policy := NewPolicy(true, nil).WithOutboundProxy(proxy).WithLookup(
		func(ctx context.Context, _ string) ([]netip.Addr, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		})
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		_, err := policy.Dialer(2*time.Second).DialContext(t.Context(), "tcp", "api.provider.test:443")
		require.ErrorIs(t, err, context.DeadlineExceeded)
		assert.Equal(t, 2*time.Second, time.Since(start))
	})
}

func TestATunnelCarriesTheProxyCredentialsAndTheHostName(t *testing.T) {
	var target, authorization string
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		target, authorization = r.Method+" "+r.Host, r.Header.Get("Proxy-Authorization")
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(proxy.Close)

	conn, err := proxiedDialer(t, true, "http://user:pass@"+proxy.Listener.Addr().String()).
		DialContext(t.Context(), "tcp", "api.provider.test:443")

	require.NoError(t, err)
	_ = conn.Close()
	assert.Equal(t, "CONNECT api.provider.test:443", target)
	assert.Equal(t, "Basic dXNlcjpwYXNz", authorization)
}

func TestAProxyThatRefusesOrStaysSilentFailsTheDial(t *testing.T) {
	refusing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	t.Cleanup(refusing.Close)
	_, err := proxiedDialer(t, true, refusing.URL).DialContext(t.Context(), "tcp", "api.provider.test:443")
	require.ErrorIs(t, err, ErrOutboundProxy)
	require.ErrorContains(t, err, "403")

	silent, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = silent.Close() })
	_, err = proxiedDialer(t, true, "http://"+silent.Addr().String()).DialContext(t.Context(), "tcp", "api.provider.test:443")
	require.ErrorIs(t, err, ErrOutboundProxy)
}

func TestProxySettings(t *testing.T) {
	proxy, ignored := newOutboundProxy(&httpproxy.Config{})
	assert.Nil(t, proxy)
	assert.Empty(t, ignored)

	proxy, ignored = newOutboundProxy(&httpproxy.Config{HTTPSProxy: "socks5://proxy.corp.test:1080"})
	assert.Nil(t, proxy)
	assert.Equal(t, []string{"HTTPS_PROXY"}, ignored)

	proxy, ignored = newOutboundProxy(&httpproxy.Config{HTTPProxy: "proxy.corp.test:3128"})
	assert.Empty(t, ignored)
	assert.Equal(t, "proxy.corp.test:3128", proxy.proxyFor("api.provider.test:443").Host)
}
