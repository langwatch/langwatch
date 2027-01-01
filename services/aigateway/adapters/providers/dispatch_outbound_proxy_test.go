package providers

import (
	"context"
	"io"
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

	"github.com/langwatch/langwatch/pkg/ssrf"
	"github.com/langwatch/langwatch/services/aigateway/adapters/egress"
	"github.com/langwatch/langwatch/services/aigateway/domain"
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

// setOutboundProxy names proxyURL in HTTPS_PROXY and clears the variables this
// machine may set beside it.
func setOutboundProxy(t *testing.T, proxyURL string) {
	t.Helper()
	for _, name := range []string{"HTTP_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy"} {
		t.Setenv(name, "")
	}
	t.Setenv("HTTPS_PROXY", proxyURL)
}

// The install's own resolver knows no public name, and nothing outside
// answers a direct connection.
//
// @scenario "A provider call goes through the operator's outbound proxy"
func TestDispatchReachesAProviderThroughTheOutboundProxy(t *testing.T) {
	port, hits := loopbackProvider(t)
	proxyURL, targets := corporateProxy(t, port)
	setOutboundProxy(t, proxyURL)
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

// proxiedPolicy blocks local calls, sends what is outside to proxyURL and
// resolves names with lookup.
func proxiedPolicy(t *testing.T, proxyURL string, allowed []string, lookup ssrf.Lookup) customerEndpointPolicy {
	t.Helper()
	setOutboundProxy(t, proxyURL)
	proxy, ignored := egress.OutboundProxyFromEnvironment(zap.NewNop())
	require.Empty(t, ignored)
	policy := newCustomerEndpointPolicy(true, false, allowed).withLookup(lookup)
	policy.egress = policy.egress.WithOutboundProxy(proxy)
	return policy
}

// @scenario "A provider call goes through the operator's outbound proxy"
func TestDirectClientsGoThroughTheOutboundProxy(t *testing.T) {
	for name, newClient := range map[string]func(customerEndpointPolicy) *http.Client{
		"codex": newCodexClient, "voyage": newVoyageClient,
	} {
		port, hits := loopbackProvider(t)
		proxyURL, targets := corporateProxy(t, port)
		client := newClient(proxiedPolicy(t, proxyURL, nil,
			func(_ context.Context, host string) ([]netip.Addr, error) {
				return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
			}))

		resp, err := client.Post("http://"+name+".provider.test:8000", "application/json", nil)

		require.NoError(t, err, name)
		_ = resp.Body.Close()
		assert.Equal(t, int32(1), hits.Load(), name)
		assert.Equal(t, name+".provider.test:8000", <-targets)
	}
}

// @scenario "A provider call goes through the operator's outbound proxy"
func TestABedrockGPTRequestUsesHTTPProxyWithoutHTTPSProxy(t *testing.T) {
	// The proxy asks a closed port, so the call fails after it chose its way out.
	proxyURL, targets := corporateProxy(t, "1")
	setOutboundProxy(t, "")
	t.Setenv("HTTP_PROXY", proxyURL)
	router, err := NewBifrostRouter(t.Context(), BifrostOptions{
		Logger: zap.NewNop(), InitialPoolSize: 10, BlockLocalHTTPCalls: true,
		lookup: func(_ context.Context, host string) ([]netip.Addr, error) {
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		},
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	_, err = router.Dispatch(t.Context(), &domain.Request{
		Type:  domain.RequestTypeChat,
		Model: "global.openai.gpt-5.5",
		Body:  []byte(`{"messages":[{"role":"user","content":"hi"}]}`),
	}, domain.Credential{
		ID: "mp-bedrock", ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{"access_key": "AKIAEXAMPLE", "secret_key": "secretexample", "region": "eu-central-1"},
	})

	require.Error(t, err)
	require.NotEmpty(t, targets, "the proxy is asked")
	assert.Equal(t, "bedrock-runtime.eu-central-1.amazonaws.com:443", <-targets)
}

// @scenario "A failed lookup sends the call to the proxy and is logged"
func TestTheEndpointCheckDoesNotWaitForASilentResolver(t *testing.T) {
	policy := proxiedPolicy(t, "http://proxy.corp.test:3128", nil,
		func(ctx context.Context, _ string) ([]netip.Addr, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		})
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		require.NoError(t, validateCustomerEndpoint(t.Context(), "https://llm.provider.test/v1", policy))
		assert.Equal(t, egress.ProxiedLookupTimeout, time.Since(start))
	})
}

// @scenario "A Bedrock VPC endpoint is called directly behind an outbound proxy"
func TestABedrockVPCEndpointIsCalledDirectly(t *testing.T) {
	const host = "vpce-1.bedrock-runtime.eu-central-1.vpce.amazonaws.com"
	port, hits := loopbackProvider(t)
	proxyURL, targets := corporateProxy(t, port)
	lookup := func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	policy := proxiedPolicy(t, proxyURL, []string{host}, lookup)
	router, err := NewBifrostRouter(t.Context(), BifrostOptions{
		Logger: zap.NewNop(), InitialPoolSize: 10, BlockLocalHTTPCalls: true,
		AllowedEndpointHosts: []string{host}, lookup: lookup,
	})
	require.NoError(t, err)
	t.Cleanup(router.Close)

	_, err = router.Dispatch(t.Context(), &domain.Request{
		Type:  domain.RequestTypeChat,
		Model: "anthropic.claude-3-5-sonnet-20240620-v1:0",
		Body:  []byte(`{"messages":[{"role":"user","content":"hi"}]}`),
	}, domain.Credential{
		ID: "mp-bedrock", ProviderID: domain.ProviderBedrock,
		Extra: map[string]string{
			"bedrock_runtime_endpoint": "http://" + host + ":" + port,
			"access_key":               "AKIAEXAMPLE", "secret_key": "secretexample", "region": "eu-central-1",
		},
	})

	require.NoError(t, err)
	assert.Equal(t, int32(1), hits.Load())
	assert.Empty(t, targets, "the proxy is never asked")
	assert.NoError(t, policy.operatorEgress().AddressError(net.ParseIP("10.0.0.8"), host),
		"a private endpoint is reachable while local calls are blocked")
}

// @scenario "An outbound proxy opens no refused address"
func TestAnEndpointWrittenAsANumberIsRefused(t *testing.T) {
	policy := proxiedPolicy(t, "http://proxy.corp.test:3128", nil, nil)
	for _, host := range []string{"2130706433", "0x7f000001", "127.1", "0251.0376.0251.0376"} {
		err := validateCustomerEndpoint(t.Context(), "https://"+host+"/v1", policy)
		assert.Equal(t, "numeric_host", egress.RefusalReason(err), host)
	}
}
