package providers

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	bfschemas "github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/aigateway/adapters/egress"
	"github.com/langwatch/langwatch/services/aigateway/domain"
)

// Scenarios: specs/security/org-private-model-endpoints.feature (@unit).

var acmeAddresses = []string{"10.20.1.21", "10.20.2.34"}

func acmeBinding(addresses ...string) domain.PrivateEndpoint {
	if len(addresses) == 0 {
		addresses = acmeAddresses
	}
	addrs := make([]netip.Addr, 0, len(addresses))
	for _, a := range addresses {
		addrs = append(addrs, netip.MustParseAddr(a))
	}
	return domain.PrivateEndpoint{Hostname: "llm.internal.acme.test", Addresses: addrs, Port: 443}
}

// refusingResolver fails the test if a lookup happens: a bound hostname must
// never be resolved.
func refusingResolver(t *testing.T) endpointResolver {
	t.Helper()
	return func(_ context.Context, host string) ([]net.IP, error) {
		t.Errorf("unexpected DNS lookup for %q", host)
		return nil, errors.New("lookup refused by test")
	}
}

func assertNoRegisteredAddress(t *testing.T, err error, addresses ...string) {
	t.Helper()
	require.Error(t, err)
	for _, a := range append(addresses, acmeAddresses...) {
		assert.NotContains(t, err.Error(), a, "a refusal must not reveal a registered address")
	}
}

func customCred(baseURL string, eps ...domain.PrivateEndpoint) domain.Credential {
	return domain.Credential{
		ID:               "mp_acme",
		ProviderID:       domain.ProviderCustom,
		APIKey:           "sk-acme",
		Extra:            map[string]string{"base_url": baseURL},
		PrivateEndpoints: domain.NewPrivateEndpointSet(eps),
	}
}

// @scenario "<path> refuses a bound endpoint it cannot pin"
func TestValidateCredentialEndpointsWithPrivateEndpoints(t *testing.T) {
	t.Parallel()

	t.Run("a bound hostname is never resolved", func(t *testing.T) {
		t.Parallel()
		// Public DNS would answer 203.0.113.10; the resolver is never asked.
		policy := policyWithResolver(true, nil, refusingResolver(t))
		policy.requireHTTPS = true
		err := validateCredentialEndpoints(t.Context(), customCred("https://llm.internal.acme.test/v1", acmeBinding()), policy)
		require.NoError(t, err)
	})

	t.Run("an explicit default port is the binding's port", func(t *testing.T) {
		t.Parallel()
		policy := policyWithResolver(true, nil, refusingResolver(t))
		err := validateCredentialEndpoints(t.Context(), customCred("https://LLM.internal.acme.test.:443/v1", acmeBinding()), policy)
		require.NoError(t, err)
	})

	refused := []struct {
		name    string
		baseURL string
		binding domain.PrivateEndpoint
		names   []string
	}{
		{"http on a bound hostname", "http://llm.internal.acme.test/v1", acmeBinding(), []string{"llm.internal.acme.test", "https"}},
		{"another port on a bound hostname", "https://llm.internal.acme.test:8443/v1", acmeBinding(), []string{"llm.internal.acme.test", "8443"}},
		{"a binding carrying a metadata address", "https://llm.internal.acme.test/v1", acmeBinding("10.20.1.21", "169.254.169.254"), []string{"llm.internal.acme.test"}},
		{"a binding carrying IPv6 metadata", "https://llm.internal.acme.test/v1", acmeBinding("fd00:ec2::254"), []string{"llm.internal.acme.test"}},
		{"a binding carrying shared-space metadata", "https://llm.internal.acme.test/v1", acmeBinding("100.100.100.200"), []string{"llm.internal.acme.test"}},
		{"a binding carrying loopback", "https://llm.internal.acme.test/v1", acmeBinding("127.0.0.1"), []string{"llm.internal.acme.test"}},
		{"a binding carrying a public address", "https://llm.internal.acme.test/v1", acmeBinding("8.8.8.8"), []string{"llm.internal.acme.test"}},
		{"a binding carrying link-local", "https://llm.internal.acme.test/v1", acmeBinding("169.254.10.1"), []string{"llm.internal.acme.test"}},
		{"a binding carrying the unspecified address", "https://llm.internal.acme.test/v1", acmeBinding("0.0.0.0"), []string{"llm.internal.acme.test"}},
	}
	for _, tc := range refused {
		t.Run("refuses "+tc.name, func(t *testing.T) {
			t.Parallel()
			policy := policyWithResolver(true, nil, refusingResolver(t))
			err := validateCredentialEndpoints(t.Context(), customCred(tc.baseURL, tc.binding), policy)
			var addrs []string
			for _, a := range tc.binding.Addresses {
				addrs = append(addrs, a.String())
			}
			assertNoRegisteredAddress(t, err, addrs...)
			for _, want := range tc.names {
				assert.Contains(t, err.Error(), want)
			}
		})
	}

	t.Run("an IP-literal base URL is never treated as bound", func(t *testing.T) {
		t.Parallel()
		literal := acmeBinding()
		literal.Hostname = "10.20.1.21"
		policy := policyWithResolver(true, nil, refusingResolver(t))
		err := validateCredentialEndpoints(t.Context(), customCred("https://10.20.1.21/v1", acmeBinding(), literal), policy)
		require.Error(t, err)
		assert.Equal(t, "private_address", egress.RefusalReason(err))
	})

	t.Run("another organization's call resolves as usual and a private answer is refused", func(t *testing.T) {
		t.Parallel()
		lookups := 0
		policy := policyWithResolver(true, nil, func(context.Context, string) ([]net.IP, error) {
			lookups++
			return []net.IP{net.ParseIP("10.20.1.21")}, nil
		})
		// Rival's credential carries Rival's bindings: none.
		err := validateCredentialEndpoints(t.Context(), customCred("https://llm.internal.acme.test/v1"), policy)
		require.Error(t, err)
		assert.Equal(t, "private_address", egress.RefusalReason(err))
		assert.Equal(t, 1, lookups)
	})

	t.Run("a binding for another hostname leaves this one on today's rules", func(t *testing.T) {
		t.Parallel()
		other := acmeBinding()
		other.Hostname = "other.acme.test"
		policy := policyWithResolver(true, nil, staticResolver("10.0.0.9"))
		err := validateCredentialEndpoints(t.Context(), customCred("https://llm.internal.acme.test/v1", other), policy)
		require.Error(t, err)
		assert.Equal(t, "private_address", egress.RefusalReason(err))
	})

	t.Run("with BLOCK_LOCAL_HTTP_CALLS false an unbound private host is allowed", func(t *testing.T) {
		t.Parallel()
		policy := policyWithResolver(false, nil, refusingResolver(t))
		err := validateCredentialEndpoints(t.Context(), customCred("https://10.0.5.3/v1"), policy)
		require.NoError(t, err)
	})

	t.Run("metadata hostnames cannot be bound", func(t *testing.T) {
		t.Parallel()
		meta := acmeBinding()
		meta.Hostname = "metadata.google.internal"
		policy := policyWithResolver(false, nil, refusingResolver(t))
		err := validateCredentialEndpoints(t.Context(), customCred("https://metadata.google.internal/v1", meta), policy)
		require.Error(t, err)
		assert.Equal(t, "metadata_endpoint", egress.RefusalReason(err))
	})

	// Every provider privateEndpointProviderSupported refuses, through each
	// URL a credential of that provider can carry.
	unpinnable := []struct {
		name     string
		provider domain.ProviderID
		extra    map[string]string
	}{
		{"an Azure endpoint", domain.ProviderAzure, map[string]string{"endpoint": "https://llm.internal.acme.test"}},
		{"an Azure base URL", domain.ProviderAzure, map[string]string{"base_url": "https://llm.internal.acme.test"}},
		{"a Bedrock base URL", domain.ProviderBedrock, map[string]string{"base_url": "https://llm.internal.acme.test", "region": "eu-west-1"}},
		{"a LangWatch base URL", domain.ProviderLangWatch, map[string]string{"base_url": "https://llm.internal.acme.test/v1"}},
		{"an OpenAI Codex base URL", domain.ProviderOpenAICodex, map[string]string{"base_url": "https://llm.internal.acme.test/v1"}},
		{"a Voyage base URL", domain.ProviderVoyage, map[string]string{"base_url": "https://llm.internal.acme.test/v1"}},
	}
	for _, tc := range unpinnable {
		t.Run("a provider that cannot be pinned is refused, not resolved: "+tc.name, func(t *testing.T) {
			t.Parallel()
			policy := policyWithResolver(true, nil, refusingResolver(t))
			cred := domain.Credential{
				ID: "mp_acme", ProviderID: tc.provider, APIKey: "k",
				Extra:            tc.extra,
				PrivateEndpoints: domain.NewPrivateEndpointSet([]domain.PrivateEndpoint{acmeBinding()}),
			}
			err := validateCredentialEndpoints(t.Context(), cred, policy)
			assertNoRegisteredAddress(t, err)
			assert.Contains(t, err.Error(), "cannot use")
			assert.Contains(t, err.Error(), "llm.internal.acme.test")
		})
	}
}

func TestPrivateEndpointAddressAllowed(t *testing.T) {
	t.Parallel()
	for addr, want := range map[string]bool{
		"10.20.1.21":        true,
		"172.16.0.5":        true,
		"192.168.3.4":       true,
		"100.64.1.1":        true,
		"fd12:3456::1":      true,
		"::ffff:10.20.1.21": true,
		"169.254.169.254":   false,
		"169.254.170.2":     false,
		"100.100.100.200":   false,
		"fd00:ec2::254":     false,
		"127.0.0.1":         false,
		"::1":               false,
		"0.0.0.0":           false,
		"8.8.8.8":           false,
		"203.0.113.10":      false,
		"fe80::1":           false,
		"224.0.0.1":         false,
	} {
		assert.Equal(t, want, privateEndpointAddressAllowed(netip.MustParseAddr(addr), false), addr)
	}
	assert.True(t, privateEndpointAddressAllowed(netip.MustParseAddr("127.0.0.1"), true), "the test seam admits loopback")
	assert.False(t, privateEndpointAddressAllowed(netip.MustParseAddr("169.254.169.254"), true), "never metadata, seam or not")
}

// recordingDial is a fake connect step: it records every address tried and
// refuses the ones listed.
type recordingDial struct {
	mu      sync.Mutex
	tried   []string
	refused map[string]bool
}

func (d *recordingDial) dial(_ context.Context, _, address string) (net.Conn, error) {
	d.mu.Lock()
	d.tried = append(d.tried, address)
	d.mu.Unlock()
	if d.refused[address] {
		return nil, &net.OpError{Op: "dial", Net: "tcp", Err: syscall.ECONNREFUSED,
			Addr: &net.TCPAddr{IP: net.ParseIP(strings.Split(address, ":")[0]), Port: 443}}
	}
	client, server := net.Pipe()
	_ = server.Close()
	return client, nil
}

func TestPrivateEndpointDialer(t *testing.T) {
	t.Parallel()

	t.Run("dials the first registered address without a lookup", func(t *testing.T) {
		t.Parallel()
		rec := &recordingDial{}
		d := privateEndpointDialer{dial: rec.dial}
		conn, err := d.DialEndpoint(t.Context(), acmeBinding(), "llm.internal.acme.test:443")
		require.NoError(t, err)
		_ = conn.Close()
		assert.Equal(t, []string{"10.20.1.21:443"}, rec.tried)
	})

	t.Run("tries the second address when the first refuses", func(t *testing.T) {
		t.Parallel()
		rec := &recordingDial{refused: map[string]bool{"10.20.1.21:443": true}}
		d := privateEndpointDialer{dial: rec.dial}
		conn, err := d.DialEndpoint(t.Context(), acmeBinding(), "llm.internal.acme.test:443")
		require.NoError(t, err)
		_ = conn.Close()
		assert.Equal(t, []string{"10.20.1.21:443", "10.20.2.34:443"}, rec.tried)
	})

	t.Run("a connect failure names the hostname and port, not the addresses", func(t *testing.T) {
		t.Parallel()
		rec := &recordingDial{refused: map[string]bool{"10.20.1.21:443": true, "10.20.2.34:443": true}}
		d := privateEndpointDialer{dial: rec.dial}
		_, err := d.DialEndpoint(t.Context(), acmeBinding(), "llm.internal.acme.test:443")
		assertNoRegisteredAddress(t, err)
		assert.Contains(t, err.Error(), "llm.internal.acme.test:443")
		assert.ErrorIs(t, err, syscall.ECONNREFUSED, "the cause stays inspectable for logs")
	})

	// @scenario "A silent address does not hold up the next one"
	t.Run("gives up on a silent address after the connect timeout and tries the next", func(t *testing.T) {
		t.Parallel()
		var mu sync.Mutex
		var tried []string
		d := privateEndpointDialer{
			connectTimeout: 20 * time.Millisecond,
			timeout:        5 * time.Second,
			dial: func(ctx context.Context, _, address string) (net.Conn, error) {
				mu.Lock()
				tried = append(tried, address)
				mu.Unlock()
				if address == "10.20.1.21:443" {
					<-ctx.Done() // a blackholed address: no answer, ever
					return nil, ctx.Err()
				}
				client, server := net.Pipe()
				_ = server.Close()
				return client, nil
			},
		}
		start := time.Now()
		conn, err := d.DialEndpoint(t.Context(), acmeBinding(), "llm.internal.acme.test:443")
		require.NoError(t, err)
		_ = conn.Close()
		assert.Less(t, time.Since(start), time.Second, "the first address's wait is the connect timeout, not the overall one")
		assert.Equal(t, []string{"10.20.1.21:443", "10.20.2.34:443"}, tried)
	})

	t.Run("stops at the overall timeout across every address", func(t *testing.T) {
		t.Parallel()
		d := privateEndpointDialer{
			connectTimeout: time.Second,
			timeout:        30 * time.Millisecond,
			dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
				<-ctx.Done()
				return nil, ctx.Err()
			},
		}
		start := time.Now()
		_, err := d.DialEndpoint(t.Context(), acmeBinding(), "llm.internal.acme.test:443")
		assertNoRegisteredAddress(t, err)
		assert.Less(t, time.Since(start), 900*time.Millisecond)
		assert.ErrorIs(t, err, context.DeadlineExceeded)
	})

	t.Run("the production dialer allows 3s per address within the caller's budget", func(t *testing.T) {
		t.Parallel()
		d := newPrivateEndpointDialer(30*time.Second, false)
		assert.Equal(t, 3*time.Second, d.connectTimeout)
		assert.Equal(t, 30*time.Second, d.timeout)
	})

	refusedTargets := map[string]string{
		"another port":     "llm.internal.acme.test:8443",
		"another hostname": "evil.acme.test:443",
		"an IP literal":    "10.20.1.21:443",
		"not host:port":    "llm.internal.acme.test",
	}
	for name, target := range refusedTargets {
		t.Run("refuses "+name+" before connecting", func(t *testing.T) {
			t.Parallel()
			rec := &recordingDial{}
			d := privateEndpointDialer{dial: rec.dial}
			_, err := d.DialEndpoint(t.Context(), acmeBinding(), target)
			assertNoRegisteredAddress(t, err)
			assert.Empty(t, rec.tried, "no connection is opened")
		})
	}

	for _, bad := range []string{"169.254.169.254", "127.0.0.1", "8.8.8.8"} {
		t.Run("refuses a binding carrying "+bad, func(t *testing.T) {
			t.Parallel()
			rec := &recordingDial{}
			d := privateEndpointDialer{dial: rec.dial}
			_, err := d.DialEndpoint(t.Context(), acmeBinding("10.20.1.21", bad), "llm.internal.acme.test:443")
			assertNoRegisteredAddress(t, err, bad)
			assert.Empty(t, rec.tried, "a corrupt binding opens nothing, not even its good address")
		})
	}
}

func TestPinnedProvider(t *testing.T) {
	t.Parallel()
	r := &BifrostRouter{anthropicCompat: newAnthropicCompatRegistry(anthropicCompatMaxEndpoints)}

	t.Run("an unbound credential keeps its provider", func(t *testing.T) {
		assert.Equal(t, bfschemas.VLLM, r.pinnedProvider(customCred("https://llm.internal.acme.test/v1"), bfschemas.VLLM))
	})

	t.Run("a bound OpenAI-compatible credential gets its own OpenAI-type provider", func(t *testing.T) {
		cred := customCred("https://llm.internal.acme.test/v1", acmeBinding())
		key := r.pinnedProvider(cred, bfschemas.VLLM)
		require.True(t, isPrivateEndpointProvider(key), key)
		endpoint, ok := r.anthropicCompat.lookup(string(key))
		require.True(t, ok)
		assert.Equal(t, bfschemas.OpenAI, endpoint.baseType)
		assert.Equal(t, "https://llm.internal.acme.test", endpoint.baseURL)
		require.NotNil(t, endpoint.pin)
		assert.Equal(t, acmeBinding(), *endpoint.pin)
		assert.Equal(t, key, r.pinnedProvider(cred, bfschemas.VLLM), "the same binding reuses its provider")
		assert.NotContains(t, string(key), "10.20", "the key does not spell an address")
	})

	t.Run("a bound OpenAI credential on the Responses lane keeps native Responses", func(t *testing.T) {
		custom := r.pinnedProvider(customCred("https://llm.internal.acme.test/v1", acmeBinding()), bfschemas.VLLM)
		cred := customCred("https://llm.internal.acme.test/v1", acmeBinding())
		cred.ProviderID = domain.ProviderOpenAI
		_, responsesKey := openAIResponsesEndpointForCred(cred)
		key := r.pinnedProvider(cred, responsesKey)
		assert.NotEqual(t, custom, key, "a chat-only pin never shares a provider with a native one")
		endpoint, ok := r.anthropicCompat.lookup(string(key))
		require.True(t, ok)
		assert.False(t, endpoint.chatOnly)
		customEndpoint, _ := r.anthropicCompat.lookup(string(custom))
		assert.True(t, customEndpoint.chatOnly)
	})

	t.Run("a bound Anthropic credential keeps the Anthropic wire", func(t *testing.T) {
		cred := customCred("https://llm.internal.acme.test", acmeBinding())
		cred.ProviderID = domain.ProviderAnthropic
		key := r.pinnedProvider(cred, mapProvider(cred))
		endpoint, ok := r.anthropicCompat.lookup(string(key))
		require.True(t, ok)
		assert.Equal(t, bfschemas.Anthropic, endpoint.baseType)
	})

	t.Run("two organizations binding one name get separate providers", func(t *testing.T) {
		rival := acmeBinding("10.20.3.5")
		acmeKey := r.pinnedProvider(customCred("https://llm.internal.acme.test/v1", acmeBinding()), bfschemas.VLLM)
		rivalKey := r.pinnedProvider(customCred("https://llm.internal.acme.test/v1", rival), bfschemas.VLLM)
		assert.NotEqual(t, acmeKey, rivalKey, "separate providers mean separate connection pools")
		endpoint, _ := r.anthropicCompat.lookup(string(rivalKey))
		assert.Equal(t, []netip.Addr{netip.MustParseAddr("10.20.3.5")}, endpoint.pin.Addresses)
	})
}

func TestPrivateEndpointProxyAuthentication(t *testing.T) {
	t.Parallel()
	p := newPrivateEndpointProxy(newAnthropicCompatRegistry(4), nil, false)
	key := privateEndpointPrefix + "0123456789abcdef"
	basic := func(user, pass string) string {
		return "Basic " + base64Std(user+":"+pass)
	}
	got, ok := p.authenticate(basic(key, p.password(key)))
	assert.True(t, ok)
	assert.Equal(t, key, got)

	_, ok = p.authenticate(basic(key, "wrong"))
	assert.False(t, ok, "a wrong secret is refused")
	_, ok = p.authenticate(basic("anthropic-url-0123", p.password("anthropic-url-0123")))
	assert.False(t, ok, "only pinned provider keys may tunnel")
	_, ok = p.authenticate("")
	assert.False(t, ok)

	other := newPrivateEndpointProxy(newAnthropicCompatRegistry(4), nil, false)
	_, ok = other.authenticate(basic(key, p.password(key)))
	assert.False(t, ok, "a password is only valid in the process that issued it")
}

func base64Std(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

// An evicted pinned provider keeps its binding until Bifrost has drained it:
// a request already running on it may still open a tunnel. Once the drain is
// over the key is unknown again.
func TestPrivateEndpointProxyServesEvictedProviderUntilDrained(t *testing.T) {
	t.Parallel()
	upstream, err := net.Listen("tcp4", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = upstream.Close() })
	go func() {
		for {
			c, err := upstream.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	port := upstream.Addr().(*net.TCPAddr).Port
	pin := domain.PrivateEndpoint{Hostname: "llm.internal.acme.test", Addresses: []netip.Addr{netip.MustParseAddr("127.0.0.1")}, Port: port}

	reg := newAnthropicCompatRegistry(1)
	proxy := newPrivateEndpointProxy(reg, nil, true)
	t.Cleanup(proxy.close)
	draining, drained := make(chan struct{}), make(chan struct{})
	reg.onEvict = func(key bfschemas.ModelProvider) {
		go func() {
			reg.releaseEvicted(key, func(bfschemas.ModelProvider) { <-draining })
			close(drained)
		}()
	}
	key := bfschemas.ModelProvider(privateEndpointPrefix + "00000000000000aa")
	reg.registerEndpoint(anthropicCompatEndpoint{baseType: bfschemas.OpenAI, pin: &pin}, key)
	reg.registerEndpoint(anthropicCompatEndpoint{baseType: bfschemas.Anthropic}, "anthropic-url-00000000000000bb")

	proxyURL, err := proxy.start()
	require.NoError(t, err)
	connect := func() string {
		conn, err := net.Dial("tcp4", strings.TrimPrefix(proxyURL, "http://"))
		require.NoError(t, err)
		defer func() { _ = conn.Close() }()
		target := "llm.internal.acme.test:" + strconv.Itoa(port)
		_, err = conn.Write([]byte("CONNECT " + target + " HTTP/1.1\r\nHost: " + target +
			"\r\nProxy-Authorization: Basic " + base64Std(string(key)+":"+proxy.password(string(key))) + "\r\n\r\n"))
		require.NoError(t, err)
		line, err := bufio.NewReader(conn).ReadString('\n')
		require.NoError(t, err)
		return strings.TrimSpace(line)
	}

	assert.Equal(t, "HTTP/1.1 200 Connection established", connect(), "a provider still draining keeps its binding")
	close(draining)
	<-drained
	assert.Contains(t, connect(), "403", "a drained provider's key is unknown")
}
