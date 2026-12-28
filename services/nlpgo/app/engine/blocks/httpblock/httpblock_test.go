package httpblock_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
)

func TestRenderTemplate_StringEscaping(t *testing.T) {
	out, warns := httpblock.RenderTemplate(`{"x":"{{ s }}"}`, map[string]any{
		"s": `hello "world"` + "\n",
	})
	assert.Empty(t, warns)
	// json.Marshal will escape both quotes and the newline.
	assert.JSONEq(t, `{"x":"hello \"world\"\n"}`, out)
}

func TestRenderTemplate_ArrayEmbedding(t *testing.T) {
	out, _ := httpblock.RenderTemplate(`{"ids": {{ ids }}}`, map[string]any{
		"ids": []any{float64(1), float64(2), float64(3)},
	})
	assert.JSONEq(t, `{"ids": [1,2,3]}`, out)
}

func TestRenderTemplate_NestedPath(t *testing.T) {
	out, _ := httpblock.RenderTemplate("{{ user.name }}", map[string]any{
		"user": map[string]any{"name": "Alice"},
	})
	assert.Equal(t, "Alice", out)
}

func TestRenderTemplate_MissingVariableEmitsWarning(t *testing.T) {
	out, warns := httpblock.RenderTemplate("{{ ghost }}", map[string]any{})
	assert.Empty(t, out)
	require.Len(t, warns, 1)
	assert.Contains(t, warns[0], "ghost")
}

func TestExtractJSONPath_RootSelector(t *testing.T) {
	data := map[string]any{"a": 1.0}
	got, err := httpblock.ExtractJSONPath(data, "$")
	require.NoError(t, err)
	assert.Equal(t, data, got)
}

func TestExtractJSONPath_NestedKey(t *testing.T) {
	data := map[string]any{
		"data": map[string]any{
			"first": map[string]any{"name": "Alice"},
		},
	}
	got, err := httpblock.ExtractJSONPath(data, "$.data.first.name")
	require.NoError(t, err)
	assert.Equal(t, "Alice", got)
}

func TestExtractJSONPath_Wildcard(t *testing.T) {
	data := map[string]any{
		"items": []any{
			map[string]any{"id": float64(1)},
			map[string]any{"id": float64(2)},
			map[string]any{"id": float64(3)},
		},
	}
	got, err := httpblock.ExtractJSONPath(data, "$.items[*].id")
	require.NoError(t, err)
	assert.Equal(t, []any{float64(1), float64(2), float64(3)}, got)
}

func TestExtractJSONPath_NoMatch(t *testing.T) {
	data := map[string]any{"present": "value"}
	_, err := httpblock.ExtractJSONPath(data, "$.missing")
	require.Error(t, err)
	assert.ErrorIs(t, err, httpblock.ErrNoMatch)
}

func TestExtractJSONPath_NumericIndex(t *testing.T) {
	data := []any{
		map[string]any{"id": float64(1)},
		map[string]any{"id": float64(2)},
	}
	got, err := httpblock.ExtractJSONPath(data, "$[1].id")
	require.NoError(t, err)
	assert.InDelta(t, 2.0, got, 1e-9)
}

func TestExtractJSONPath_NegativeSliceAndIndex(t *testing.T) {
	data := map[string]any{"messages": []any{
		map[string]any{"content": "first"},
		map[string]any{"content": "last"},
	}}
	got, err := httpblock.ExtractJSONPath(data, "$.messages[-1:].content")
	require.NoError(t, err)
	assert.Equal(t, "last", got)

	got, err = httpblock.ExtractJSONPath(data, "$.messages[-1].content")
	require.NoError(t, err)
	assert.Equal(t, "last", got)

	got, err = httpblock.ExtractJSONPath(data, "$.messages[:5].content")
	require.NoError(t, err)
	assert.Equal(t, []any{"first", "last"}, got)
}

func TestSSRF_BlocksLoopback(t *testing.T) {
	for _, u := range []string{
		"http://127.0.0.1/x",
		"http://localhost/",
		"http://0.0.0.0/x",
		"http://[::1]/",
		"http://10.0.0.1/x",
		"http://192.168.0.1/x",
		"http://169.254.169.254/latest/meta-data/",
	} {
		t.Run(u, func(t *testing.T) {
			err := httpblock.CheckURL(u, httpblock.SSRFOptions{})
			require.Error(t, err)
		})
	}
}

func TestSSRF_AllowList(t *testing.T) {
	err := httpblock.CheckURL("http://127.0.0.1:9001/x", httpblock.SSRFOptions{
		AllowedHosts: []string{"127.0.0.1"},
	})
	assert.NoError(t, err)
}

func TestSSRF_AlwaysBlocksMetadataEvenIfAllowed(t *testing.T) {
	err := httpblock.CheckURL("http://169.254.169.254/x", httpblock.SSRFOptions{
		AllowedHosts: []string{"169.254.169.254"},
	})
	require.Error(t, err)
}

func TestSSRF_DNSResolutionToPrivate(t *testing.T) {
	resolver := func(host string) ([]net.IP, error) {
		return []net.IP{net.ParseIP("10.0.0.5")}, nil
	}
	err := httpblock.CheckURL("http://internal.test/", httpblock.SSRFOptions{
		Resolver: resolver,
	})
	require.Error(t, err)
}

// observedLogs returns a logger plus the buffer its entries land in, so a test
// can assert on what an operator would actually read.
func observedLogs() (*zap.Logger, *observer.ObservedLogs) {
	core, logs := observer.New(zap.InfoLevel)
	return zap.New(core), logs
}

// The ranges pkg/ssrf added on top of the historical deny set. Permitting
// these by default is what keeps a self-hosted upgrade from breaking a
// workflow that reaches an internal service over, say, Tailscale.
var newlyCoveredAddresses = []string{
	"100.64.0.1",  // CGNAT / Tailscale (RFC 6598)
	"240.0.0.1",   // reserved (RFC 1112)
	"198.18.0.1",  // benchmarking (RFC 2544)
	"192.0.2.1",   // TEST-NET-1 (RFC 5737)
	"224.0.1.1",   // multicast, not link-local
	"203.0.113.1", // TEST-NET-3 (RFC 5737)
}

func TestSSRF_WhenStrictEgressIsOff(t *testing.T) {
	t.Run("permits addresses outside the historical deny set", func(t *testing.T) {
		for _, ip := range newlyCoveredAddresses {
			t.Run(ip, func(t *testing.T) {
				err := httpblock.CheckURL("http://"+ip+"/x", httpblock.SSRFOptions{})
				assert.NoError(t, err,
					"%s was reachable before strict egress existed and must stay reachable by default", ip)
			})
		}
	})

	t.Run("logs each permitted non-public address so the operator can prepare", func(t *testing.T) {
		logger, logs := observedLogs()
		err := httpblock.CheckURL("http://100.64.0.1/x", httpblock.SSRFOptions{Logger: logger})
		require.NoError(t, err)

		entries := logs.FilterMessage("ssrf_permitted_non_public_address").All()
		require.Len(t, entries, 1, "a permitted non-public address must be reported exactly once")

		fields := entries[0].ContextMap()
		assert.Equal(t, "100.64.0.1", fields["address"])
		assert.Contains(t, fields["range"], "100.64.0.0/10")
		assert.Contains(t, fields["range"], "RFC 6598", "the log must name the RFC, not just the CIDR")
		assert.Contains(t, fields["hint"], "ALLOWED_PROXY_HOSTS",
			"the hint must tell the operator how to keep this working under strict egress")
	})

	t.Run("still refuses the historical deny set", func(t *testing.T) {
		for _, ip := range []string{"127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.1.1"} {
			t.Run(ip, func(t *testing.T) {
				err := httpblock.CheckURL("http://"+ip+"/x", httpblock.SSRFOptions{})
				require.Error(t, err)
			})
		}
	})

	t.Run("still refuses cloud metadata", func(t *testing.T) {
		// Azure WireServer is globally-routable-looking and sits in no
		// special range, so only the metadata set catches it. It was
		// reachable before pkg/ssrf; that hole closes for everyone.
		err := httpblock.CheckURL("http://168.63.129.16/x", httpblock.SSRFOptions{})
		require.Error(t, err)
	})
}

func TestSSRF_WhenStrictEgressIsOn(t *testing.T) {
	t.Run("refuses every non-globally-routable address", func(t *testing.T) {
		for _, ip := range newlyCoveredAddresses {
			t.Run(ip, func(t *testing.T) {
				err := httpblock.CheckURL("http://"+ip+"/x", httpblock.SSRFOptions{
					StrictPublicOnly: true,
				})
				require.Error(t, err)
			})
		}
	})

	t.Run("names the range and the escape hatch in the refusal log", func(t *testing.T) {
		logger, logs := observedLogs()
		err := httpblock.CheckURL("http://100.64.0.1/x", httpblock.SSRFOptions{
			StrictPublicOnly: true,
			Logger:           logger,
		})
		require.Error(t, err)

		entries := logs.FilterMessage("ssrf_refused").All()
		require.Len(t, entries, 1)

		fields := entries[0].ContextMap()
		assert.Equal(t, "strict_public_only", fields["reason"])
		assert.Contains(t, fields["range"], "CGNAT")
		assert.Contains(t, fields["hint"], "ALLOWED_PROXY_HOSTS")
	})

	t.Run("keeps the allow-list working as the escape hatch", func(t *testing.T) {
		err := httpblock.CheckURL("http://100.64.0.1/x", httpblock.SSRFOptions{
			StrictPublicOnly: true,
			AllowedHosts:     []string{"100.64.0.1"},
		})
		assert.NoError(t, err)
	})

	t.Run("permits globally routable addresses", func(t *testing.T) {
		err := httpblock.CheckURL("http://93.184.216.34/x", httpblock.SSRFOptions{
			StrictPublicOnly: true,
		})
		assert.NoError(t, err)
	})
}

func TestSSRF_RefusalLogNeverReachesTheCaller(t *testing.T) {
	// The log names the range; the error must not. An SSRF refusal that
	// echoes which internal range was hit hands the tenant a network map.
	logger, logs := observedLogs()
	err := httpblock.CheckURL("http://10.1.2.3/x", httpblock.SSRFOptions{Logger: logger})

	require.Error(t, err)
	assert.Equal(t, "ssrf_blocked", err.Error())
	require.NotEmpty(t, logs.FilterMessage("ssrf_refused").All(),
		"the detail belongs in the log, which is why the error can stay opaque")
}

func TestSSRF_StrictEgressAppliesAtDialTime(t *testing.T) {
	// CheckURL is the optimistic gate; SafeDialer is the one that holds
	// under DNS rebinding. Strict mode must be enforced in both.
	dial := httpblock.SafeDialer(httpblock.SSRFOptions{
		StrictPublicOnly: true,
		Resolver: func(host string) ([]net.IP, error) {
			return []net.IP{net.ParseIP("100.64.0.1")}, nil
		},
	})
	_, err := dial(context.Background(), "tcp", "rebind.test:80")
	require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
}

func TestExecute_HappyPath(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		assert.Equal(t, http.MethodPost, r.Method)
		assert.Equal(t, "Bearer tok-abc", r.Header.Get("Authorization"))
		var got map[string]any
		assert.NoError(t, json.Unmarshal(body, &got))
		assert.Equal(t, "ping", got["q"])
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"result":"pong"}`)
	}))
	defer srv.Close()
	host, _, _ := net.SplitHostPort(srv.Listener.Addr().String())

	exec := httpblock.New(httpblock.Options{
		SSRF: httpblock.SSRFOptions{AllowedHosts: []string{host}},
	})
	res, err := exec.Execute(context.Background(), httpblock.Request{
		URL:          srv.URL + "/echo",
		Method:       "POST",
		BodyTemplate: `{"q":"{{ q }}"}`,
		OutputPath:   "$.result",
		Auth:         &httpblock.Auth{Type: "bearer", Token: "tok-abc"},
		Inputs:       map[string]any{"q": "ping"},
	})
	require.NoError(t, err)
	assert.Equal(t, "pong", res.Output)
	assert.Equal(t, http.StatusOK, res.StatusCode)
}

// The response headers are diagnostics: they travel into the workflow's
// execution state and onto the screen of whoever opens it. A cookie handed out
// by the endpoint is a live session, so the name survives and the value does
// not, while the headers an author is actually debugging stay readable.
func TestExecute_RedactsCredentialResponseHeaders(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Request-Id", "req-42")
		w.Header().Set("X-Api-Version", "2026-08-01")
		w.Header().Set("X-Idempotency-Key", "req-42")
		w.Header().Add("Set-Cookie", "session=super-secret; HttpOnly")
		w.Header().Add("Set-Cookie", "refresh=also-secret")
		// Convention says these are request headers. An upstream can send them
		// anyway, and Go hands us whatever arrived.
		w.Header().Set("Authorization", "Bearer super-secret-echo")
		w.Header().Set("X-Authorization", "super-secret-variant")
		w.Header().Set("X-Auth", "super-secret-short")
		w.Header().Set("X-Amz-Security-Token", "super-secret-sts")
		w.Header().Set("X-Api-Key", "super-secret-key")
		// A challenge names the scheme and realm rather than handing out access.
		w.Header().Set("WWW-Authenticate", `Bearer realm="agents"`)
		_, _ = io.WriteString(w, `{"result":"pong"}`)
	}))
	defer srv.Close()
	host, _, _ := net.SplitHostPort(srv.Listener.Addr().String())

	exec := httpblock.New(httpblock.Options{
		SSRF: httpblock.SSRFOptions{AllowedHosts: []string{host}},
	})
	res, err := exec.Execute(context.Background(), httpblock.Request{
		URL:    srv.URL + "/echo",
		Method: http.MethodGet,
	})
	require.NoError(t, err)

	for _, name := range []string{
		"Set-Cookie", "Authorization", "X-Authorization", "X-Auth",
		"X-Amz-Security-Token", "X-Api-Key",
	} {
		assert.Equal(t, "[REDACTED]", res.ResponseHeaders[name],
			"%s hands out access rather than describing it", name)
	}

	// Half the value of reporting headers at all is the ones an author came to
	// read, and none of these is a credential.
	assert.Equal(t, "req-42", res.ResponseHeaders["X-Request-Id"])
	assert.Equal(t, "2026-08-01", res.ResponseHeaders["X-Api-Version"])
	assert.Equal(t, "req-42", res.ResponseHeaders["X-Idempotency-Key"])
	assert.Equal(t, "application/json", res.ResponseHeaders["Content-Type"])
	assert.Equal(t, `Bearer realm="agents"`, res.ResponseHeaders["Www-Authenticate"],
		"a 401 is undebuggable without the challenge that caused it")

	for name, value := range res.ResponseHeaders {
		assert.NotContains(t, value, "secret", "header %q leaked a credential", name)
	}
}

func TestExecute_TimeoutAbortsRequest(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(2 * time.Second)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	host, _, _ := net.SplitHostPort(srv.Listener.Addr().String())

	exec := httpblock.New(httpblock.Options{
		SSRF: httpblock.SSRFOptions{AllowedHosts: []string{host}},
	})
	start := time.Now()
	_, err := exec.Execute(context.Background(), httpblock.Request{
		URL:       srv.URL + "/slow",
		Method:    "GET",
		TimeoutMS: 250,
	})
	elapsed := time.Since(start)
	require.Error(t, err)
	assert.Less(t, elapsed, 1*time.Second)
}

func TestExecute_NonSuccessStatusReturnsUpstreamError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = io.WriteString(w, `{"err":"boom"}`)
	}))
	defer srv.Close()
	host, _, _ := net.SplitHostPort(srv.Listener.Addr().String())

	exec := httpblock.New(httpblock.Options{
		SSRF: httpblock.SSRFOptions{AllowedHosts: []string{host}},
	})
	_, err := exec.Execute(context.Background(), httpblock.Request{
		URL:    srv.URL + "/broken",
		Method: "GET",
	})
	require.Error(t, err)
	var ue *httpblock.UpstreamError
	require.ErrorAs(t, err, &ue)
	assert.Equal(t, 503, ue.Status)
	assert.Contains(t, string(ue.Body), "boom")
}

func TestExecute_ApiKeyAuth(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "secret-123", r.Header.Get("X-API-Key"))
		_, _ = io.WriteString(w, `{}`)
	}))
	defer srv.Close()
	host, _, _ := net.SplitHostPort(srv.Listener.Addr().String())

	exec := httpblock.New(httpblock.Options{
		SSRF: httpblock.SSRFOptions{AllowedHosts: []string{host}},
	})
	_, err := exec.Execute(context.Background(), httpblock.Request{
		URL:    srv.URL + "/x",
		Method: "GET",
		Auth:   &httpblock.Auth{Type: "api_key", Header: "X-API-Key", Value: "secret-123"},
	})
	require.NoError(t, err)
}

func TestExecute_BasicAuth(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		assert.Contains(t, auth, "Basic ")
		_, _ = io.WriteString(w, `{}`)
	}))
	defer srv.Close()
	host, _, _ := net.SplitHostPort(srv.Listener.Addr().String())

	exec := httpblock.New(httpblock.Options{
		SSRF: httpblock.SSRFOptions{AllowedHosts: []string{host}},
	})
	_, err := exec.Execute(context.Background(), httpblock.Request{
		URL:    srv.URL + "/x",
		Method: "GET",
		Auth:   &httpblock.Auth{Type: "basic", Username: "u", Password: "p"},
	})
	require.NoError(t, err)
}

func TestExecute_BlocksSSRF(t *testing.T) {
	exec := httpblock.New(httpblock.Options{})
	_, err := exec.Execute(context.Background(), httpblock.Request{
		URL:    "http://127.0.0.1:9001/x",
		Method: "GET",
	})
	require.Error(t, err)
	assert.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
}

// TestSafeDialer_BlocksPrivateIPAtDialTime simulates the DNS-rebinding
// TOCTOU: the resolver returns a private IP at dial time, and the
// dialer must reject before opening a connection. This is independent
// of CheckURL — it's the second line of defense.
func TestSafeDialer_BlocksPrivateIPAtDialTime(t *testing.T) {
	dial := httpblock.SafeDialer(httpblock.SSRFOptions{
		Resolver: func(host string) ([]net.IP, error) {
			return []net.IP{net.ParseIP("10.0.0.5")}, nil
		},
	})
	_, err := dial(context.Background(), "tcp", "rebound.example:80")
	require.Error(t, err)
	assert.ErrorIs(t, err, httpblock.ErrSSRFBlocked,
		"expected ErrSSRFBlocked, got %v", err)
}

func TestSafeDialer_BlocksMetadataIPAtDialTime(t *testing.T) {
	dial := httpblock.SafeDialer(httpblock.SSRFOptions{
		Resolver: func(host string) ([]net.IP, error) {
			return []net.IP{net.ParseIP("169.254.169.254")}, nil
		},
	})
	_, err := dial(context.Background(), "tcp", "imds-bait.example:80")
	require.Error(t, err)
	assert.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
}

// @scenario "An allowlisted hostname that resolves to the metadata address is refused"
func TestSafeDialer_RefusesAnAllowlistedNameThatResolvesToMetadata(t *testing.T) {
	opts := httpblock.SSRFOptions{
		AllowedHosts: []string{"imds-bait.example"},
		Resolver: func(string) ([]net.IP, error) {
			return []net.IP{net.ParseIP("10.0.0.5"), net.ParseIP("169.254.169.254")}, nil
		},
	}
	_, err := httpblock.SafeDialer(opts)(context.Background(), "tcp", "imds-bait.example:80")
	require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
	require.ErrorIs(t, httpblock.CheckURL("http://imds-bait.example/latest/meta-data/", opts), httpblock.ErrSSRFBlocked)
}

// @scenario "The HTTP block falls back across the addresses it checked"
func TestSafeDialer_DialsAnAllowlistedPrivateNameAtTheCheckedAddress(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer func() { _ = ln.Close() }()
	_, port, _ := net.SplitHostPort(ln.Addr().String())

	dial := httpblock.SafeDialer(httpblock.SSRFOptions{
		AllowedHosts: []string{"agent.corp.local"},
		Resolver: func(string) ([]net.IP, error) {
			// Nothing listens on the IPv6 loopback, so the dial must fall back.
			return []net.IP{net.ParseIP("::1"), net.ParseIP("127.0.0.1")}, nil
		},
	})
	conn, err := dial(context.Background(), "tcp", net.JoinHostPort("agent.corp.local", port))
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	assert.Equal(t, ln.Addr().String(), conn.RemoteAddr().String())
}

// @scenario "The HTTP block falls back across the addresses it checked"
func TestSafeDialer_ASilentAddressDoesNotSpendTheWholeDeadline(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer func() { _ = ln.Close() }()
	_, port, _ := net.SplitHostPort(ln.Addr().String())

	dial := httpblock.SafeDialer(httpblock.SSRFOptions{
		AllowedHosts: []string{"agent.corp.local"},
		Resolver: func(string) ([]net.IP, error) {
			// 192.0.2.1 is a documentation address: a dial to it hangs or fails.
			return []net.IP{net.ParseIP("192.0.2.1"), net.ParseIP("127.0.0.1")}, nil
		},
	})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	conn, err := dial(ctx, "tcp", net.JoinHostPort("agent.corp.local", port))
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	assert.Equal(t, ln.Addr().String(), conn.RemoteAddr().String())
}

// @scenario "The HTTP block falls back across the addresses it checked"
func TestSafeDialer_FallsBackAcrossCheckedAddressesWithoutAnAllowlist(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer func() { _ = ln.Close() }()
	_, port, _ := net.SplitHostPort(ln.Addr().String())

	dial := httpblock.SafeDialer(httpblock.SSRFOptions{
		AllowLocal: true,
		Resolver: func(string) ([]net.IP, error) {
			// Nothing listens on the IPv6 loopback, so the dial must fall back.
			return []net.IP{net.ParseIP("::1"), net.ParseIP("127.0.0.1")}, nil
		},
	})
	// A .localhost name: loopback is reached only through a loopback name.
	conn, err := dial(context.Background(), "tcp", net.JoinHostPort("agent.localhost", port))
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	assert.Equal(t, ln.Addr().String(), conn.RemoteAddr().String())
}

// TestSafeDialer_BlocksLiteralPrivateIP catches direct dials by IP.
func TestSafeDialer_BlocksLiteralPrivateIP(t *testing.T) {
	dial := httpblock.SafeDialer(httpblock.SSRFOptions{})
	_, err := dial(context.Background(), "tcp", "10.0.0.1:80")
	require.Error(t, err)
	assert.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
}

// TestExecute_TruncatedBodySurfacesError proves a partial-read on a
// 2xx response is no longer silently downgraded to garbled output.
// The upstream declares Content-Length: 100 but only writes 7 bytes
// before the connection closes; net/http surfaces io.ErrUnexpectedEOF
// and the executor must propagate that as a clean error rather than
// piping a truncated JSON string into downstream nodes.
func TestExecute_TruncatedBodySurfacesError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"a":1}`)) // 7 of declared 100
	}))
	defer srv.Close()
	host, _, _ := net.SplitHostPort(srv.Listener.Addr().String())

	exec := httpblock.New(httpblock.Options{
		SSRF: httpblock.SSRFOptions{AllowedHosts: []string{host}},
	})
	_, err := exec.Execute(context.Background(), httpblock.Request{
		URL:    srv.URL + "/short",
		Method: "GET",
	})
	require.Error(t, err, "partial 2xx response must surface as an error, not be silently truncated")
	assert.Contains(t, err.Error(), "httpblock", "error should be tagged with the executor namespace")
}

// TestExecute_TruncatesResponseAtMaxBytes proves the configured cap
// is honored (Options.MaxResponseBytes was previously documented but
// not wired — every response was capped at the hard-coded 4 MiB).
func TestExecute_TruncatesResponseAtMaxBytes(t *testing.T) {
	payload := make([]byte, 1024)
	for i := range payload {
		payload[i] = 'x'
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write(payload)
	}))
	defer srv.Close()
	host, _, _ := net.SplitHostPort(srv.Listener.Addr().String())

	exec := httpblock.New(httpblock.Options{
		SSRF:             httpblock.SSRFOptions{AllowedHosts: []string{host}},
		MaxResponseBytes: 64,
	})
	res, err := exec.Execute(context.Background(), httpblock.Request{
		URL:    srv.URL + "/big",
		Method: "GET",
	})
	require.NoError(t, err)
	require.NotNil(t, res)
	// Response is non-JSON so executor falls back to string output.
	assert.Len(t, res.UpstreamBody, 64,
		"expected MaxResponseBytes to truncate at 64, got %d", len(res.UpstreamBody))
}

// TestDefaultTimeoutAccommodatesSlowAgents pins the per-request HTTP
// block default timeout at 12 minutes. langwatch_nlp regression
// 06f93d1eb bumped from 30s to 300s ("increase HTTP agent default
// timeout to 5 minutes") but didn't go far enough — customer agent
// backends routinely take 10+ minutes (RAG retrieval, multi-step
// scrapers, sub-workflow chains). The Go path anchors at 12 minutes
// per owner directive: high enough to cover real agents, with a
// 3-minute margin under Lambda's 15-minute hard execution cap so the
// response payload has time to drain and the rest of the workflow
// to finalize. A regression to a shorter default would silently kill
// slow-agent calls.
func TestDefaultTimeoutAccommodatesSlowAgents(t *testing.T) {
	if httpblock.DefaultTimeout != 12*time.Minute {
		t.Errorf("httpblock.DefaultTimeout = %s; want 12m (slow agents take 10+ min, Lambda capped at 15min so 3min margin)",
			httpblock.DefaultTimeout)
	}
}

// BLOCK_LOCAL_HTTP_CALLS=false reaches the engine as AllowLocal. A self-hosted
// install whose agent runs on its own network is the case it exists for, and
// the engine refusing it regardless of the setting is what made an HTTP agent
// pass its test button and then fail the evaluation with ssrf_blocked.
func TestSSRF_WhenLocalDestinationsArePermitted(t *testing.T) {
	permissive := httpblock.SSRFOptions{
		AllowLocal: true,
		Resolver: func(_ string) ([]net.IP, error) {
			return []net.IP{net.ParseIP("127.0.0.1")}, nil
		},
	}

	t.Run("permits the private and loopback set", func(t *testing.T) {
		for _, u := range []string{
			"http://127.0.0.1/x",
			"http://localhost/",
			"http://[::1]/",
			"http://10.0.0.1/x",
			"http://192.168.0.1/x",
			"http://172.16.4.9/x",
		} {
			t.Run(u, func(t *testing.T) {
				assert.NoError(t, httpblock.CheckURL(u, permissive))
			})
		}
	})

	t.Run("permits a hostname that resolves to a private address", func(t *testing.T) {
		err := httpblock.CheckURL("http://agent.internal/", httpblock.SSRFOptions{
			AllowLocal: true,
			Resolver: func(_ string) ([]net.IP, error) {
				return []net.IP{net.ParseIP("10.0.0.5")}, nil
			},
		})
		assert.NoError(t, err)
	})

	t.Run("still refuses cloud metadata", func(t *testing.T) {
		for _, u := range []string{
			"http://169.254.169.254/latest/meta-data/",
			"http://metadata.google.internal/",
			"http://168.63.129.16/x",
		} {
			t.Run(u, func(t *testing.T) {
				require.Error(t, httpblock.CheckURL(u, permissive),
					"%s stays refused however permissive the deployment is", u)
			})
		}
	})

	t.Run("strict egress overrides the permission", func(t *testing.T) {
		err := httpblock.CheckURL("http://10.0.0.1/x", httpblock.SSRFOptions{
			AllowLocal:       true,
			StrictPublicOnly: true,
		})
		require.ErrorIs(t, err, httpblock.ErrSSRFBlocked,
			"strict egress means globally routable only, which a private address is not")
	})

	t.Run("holds at dial time, not just at the check", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
		}))
		defer srv.Close()

		dial := httpblock.SafeDialer(httpblock.SSRFOptions{AllowLocal: true})
		conn, err := dial(context.Background(), "tcp", strings.TrimPrefix(srv.URL, "http://"))
		require.NoError(t, err, "the dialer must permit what CheckURL permitted")
		require.NoError(t, conn.Close())
	})
}

// The end-to-end shape a customer reported: an HTTP agent pointed at a service
// on their own network, which the engine refused while the rest of the product
// reached it happily.
func TestExecute_ReachesALocalEndpointWhenPermitted(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"answer":"from the internal service"}`))
	}))
	defer srv.Close()

	exec := httpblock.New(httpblock.Options{
		SSRF: httpblock.SSRFOptions{AllowLocal: true},
	})
	res, err := exec.Execute(context.Background(), httpblock.Request{
		URL:        srv.URL,
		Method:     http.MethodGet,
		OutputPath: "$.answer",
	})

	require.NoError(t, err)
	assert.Equal(t, "from the internal service", res.Output)
}

// The early check sees a public address and the connection sees loopback.
// Local calls are allowed, so private addresses stay reachable, but loopback
// is reached only through a loopback name or the allowlist.
//
// @scenario "A workflow HTTP call whose name resolves to loopback only at connect time is not reached"
func TestExecute_DoesNotReachLoopbackWhenTheNameRebindsAfterTheCheck(t *testing.T) {
	var hits int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits++
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer srv.Close()
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())

	lookups := 0
	exec := httpblock.New(httpblock.Options{SSRF: httpblock.SSRFOptions{
		AllowLocal: true,
		Resolver: func(string) ([]net.IP, error) {
			lookups++
			if lookups == 1 {
				return []net.IP{net.ParseIP("93.184.216.34")}, nil
			}
			return []net.IP{net.ParseIP("127.0.0.1")}, nil
		},
	}})
	_, err := exec.Execute(context.Background(), httpblock.Request{
		URL: "http://rebind.example:" + port + "/", Method: "GET",
	})

	require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
	assert.Zero(t, hits, "the loopback listener must never see the request")
}

// @scenario "Loopback is reached only through a loopback name or the allowlist"
func TestSafeDialer_ReachesLoopbackOnlyThroughALoopbackNameOrTheAllowlist(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer func() { _ = ln.Close() }()
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	loopback := func(string) ([]net.IP, error) { return []net.IP{net.ParseIP("127.0.0.1")}, nil }
	unspecified4 := func(string) ([]net.IP, error) { return []net.IP{net.ParseIP("0.0.0.0")}, nil }
	unspecified6 := func(string) ([]net.IP, error) { return []net.IP{net.ParseIP("::")}, nil }

	for _, tc := range []struct {
		name    string
		opts    httpblock.SSRFOptions
		host    string
		allowed bool
	}{
		{"a public name, local calls allowed", httpblock.SSRFOptions{AllowLocal: true, Resolver: loopback}, "rebind.example", false},
		{"localhost, local calls allowed", httpblock.SSRFOptions{AllowLocal: true, Resolver: loopback}, "localhost", true},
		{"a .localhost name, local calls allowed", httpblock.SSRFOptions{AllowLocal: true, Resolver: loopback}, "agent.localhost", true},
		{"the loopback literal, local calls allowed", httpblock.SSRFOptions{AllowLocal: true}, "127.0.0.1", true},
		{"an allowlisted name", httpblock.SSRFOptions{AllowedHosts: []string{"rebind.example"}, Resolver: loopback}, "rebind.example", true},
		{"the metadata literal, local calls allowed", httpblock.SSRFOptions{AllowLocal: true}, "169.254.169.254", false},
		{"a public name resolving to 0.0.0.0, local calls allowed", httpblock.SSRFOptions{AllowLocal: true, Resolver: unspecified4}, "rebind.example", false},
		{"a public name resolving to ::, local calls allowed", httpblock.SSRFOptions{AllowLocal: true, Resolver: unspecified6}, "rebind.example", false},
		{"an allowlisted name resolving to 0.0.0.0", httpblock.SSRFOptions{AllowedHosts: []string{"rebind.example"}, Resolver: unspecified4}, "rebind.example", false},
		{"the 0.0.0.0 literal, local calls allowed", httpblock.SSRFOptions{AllowLocal: true}, "0.0.0.0", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn, err := httpblock.SafeDialer(tc.opts)(context.Background(), "tcp", net.JoinHostPort(tc.host, port))
			if !tc.allowed {
				require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
				return
			}
			require.NoError(t, err)
			_ = conn.Close()
		})
	}
}

// @scenario "A workflow HTTP call never reaches a link-local address"
func TestCheckURL_RefusesLinkLocalWhateverThePolicy(t *testing.T) {
	linkLocal := func(string) ([]net.IP, error) { return []net.IP{net.ParseIP("169.254.1.1")}, nil }
	unresolvable := func(string) ([]net.IP, error) { return nil, errors.New("no such host") }
	for _, tc := range []struct {
		name string
		url  string
		opts httpblock.SSRFOptions
	}{
		{"a link-local literal, local calls allowed", "http://169.254.1.1:9001/", httpblock.SSRFOptions{AllowLocal: true}},
		{"a name resolving to link-local, local calls allowed", "http://runtime.example:9001/", httpblock.SSRFOptions{AllowLocal: true, Resolver: linkLocal}},
		{"an allowlisted name resolving to link-local", "http://runtime.example:9001/", httpblock.SSRFOptions{AllowedHosts: []string{"runtime.example"}, Resolver: linkLocal}},
		{"an IPv6 link-local literal, local calls allowed", "http://[fe80::1]:9001/", httpblock.SSRFOptions{AllowLocal: true}},
		{"a scoped IPv6 link-local literal, local calls allowed", "http://[fe80::1%25eth0]:9001/", httpblock.SSRFOptions{AllowLocal: true}},
		{"a scoped IPv6 link-local literal, allowlisted", "http://[fe80::1%25eth0]:9001/", httpblock.SSRFOptions{AllowedHosts: []string{"fe80::1%eth0"}}},
		{"a scoped IPv6 link-local literal, never looked up", "http://[fe80::1%25eth0]:9001/", httpblock.SSRFOptions{AllowLocal: true, Resolver: unresolvable}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.ErrorIs(t, httpblock.CheckURL(tc.url, tc.opts), httpblock.ErrSSRFBlocked)
			host := strings.TrimSuffix(strings.TrimPrefix(tc.url, "http://"), "/")
			_, err := httpblock.SafeDialer(tc.opts)(context.Background(), "tcp", host)
			require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
		})
	}
}

// @scenario "A workflow HTTP call never reaches a link-local address"
func TestExecute_ARedirectThroughAProxyIsJudgedBeforeItIsSent(t *testing.T) {
	var proxied []string
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxied = append(proxied, r.URL.String())
		if r.URL.Host == "public.example" {
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer proxy.Close()
	proxyURL, err := url.Parse(proxy.URL)
	require.NoError(t, err)

	exec := httpblock.New(httpblock.Options{
		Client: &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)}},
		SSRF: httpblock.SSRFOptions{
			AllowLocal: true,
			Resolver:   func(string) ([]net.IP, error) { return []net.IP{net.ParseIP("93.184.216.34")}, nil },
		},
	})
	_, err = exec.Execute(context.Background(), httpblock.Request{Method: http.MethodGet, URL: "http://public.example/start"})
	require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
	assert.Equal(t, []string{"http://public.example/start"}, proxied, "the redirect target never reaches the proxy")
}

// @scenario "The HTTP block falls back across the addresses it checked"
func TestSafeDialer_RefusesAResolverAnswerItCannotRead(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer func() { _ = ln.Close() }()
	_, port, _ := net.SplitHostPort(ln.Addr().String())

	dial := httpblock.SafeDialer(httpblock.SSRFOptions{
		AllowLocal: true,
		Resolver: func(string) ([]net.IP, error) {
			return []net.IP{net.ParseIP("127.0.0.1"), {10, 0, 0}}, nil
		},
	})
	_, err = dial(context.Background(), "tcp", net.JoinHostPort("agent.localhost", port))
	require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
}

// @scenario "A workflow HTTP call never reaches a link-local address"
func TestExecute_AClientThatStopsAtARedirectKeepsItsAnswer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
	}))
	defer srv.Close()

	exec := httpblock.New(httpblock.Options{
		Client: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		SSRF:   httpblock.SSRFOptions{AllowLocal: true},
	})
	res, err := exec.Execute(context.Background(), httpblock.Request{Method: http.MethodGet, URL: srv.URL + "/start"})
	require.NotErrorIs(t, err, httpblock.ErrSSRFBlocked, "a hop the client does not follow is never judged")
	require.NotNil(t, res)
	assert.Equal(t, http.StatusFound, res.StatusCode, "the redirect is answered, never followed")
}

// @scenario "A workflow HTTP call never reaches a link-local address"
func TestExecute_AClientThatStopsAtACrossOriginRedirectKeepsItsAnswerWithCredentials(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
	}))
	defer srv.Close()

	exec := httpblock.New(httpblock.Options{
		Client: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		SSRF:   httpblock.SSRFOptions{AllowLocal: true},
	})
	res, err := exec.Execute(context.Background(), httpblock.Request{
		Method: http.MethodGet, URL: srv.URL + "/start", Headers: map[string]string{"Authorization": "Bearer t"},
	})
	require.NotErrorIs(t, err, httpblock.ErrCrossOriginRedirect, "a hop the client does not follow carries nothing anywhere")
	require.NotErrorIs(t, err, httpblock.ErrSSRFBlocked, "a hop the client does not follow is never judged")
	require.NotNil(t, res)
	assert.Equal(t, http.StatusFound, res.StatusCode, "the redirect is answered, never followed")
}

// stallingResolver answers slow.example only after a few seconds, or when released.
func stallingResolver(calls *int, release <-chan struct{}) func(string) ([]net.IP, error) {
	return func(host string) ([]net.IP, error) {
		if host != "slow.example" {
			return nil, errors.New("no such host")
		}
		*calls++
		select {
		case <-release:
		case <-time.After(3 * time.Second):
		}
		return []net.IP{net.ParseIP("93.184.216.34")}, nil
	}
}

// @scenario "A workflow HTTP call never reaches a link-local address"
func TestExecute_ARedirectCheckEndsWithTheRequestTimeout(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://slow.example/next", http.StatusFound)
	}))
	defer srv.Close()
	release := make(chan struct{})
	defer close(release)
	var calls int

	exec := httpblock.New(httpblock.Options{SSRF: httpblock.SSRFOptions{AllowLocal: true, Resolver: stallingResolver(&calls, release)}})
	start := time.Now()
	_, err := exec.Execute(context.Background(), httpblock.Request{Method: http.MethodGet, URL: srv.URL + "/start", TimeoutMS: 200})
	require.Error(t, err)
	assert.Less(t, time.Since(start), 2*time.Second, "the lookup ends with the request's timeout")
}

// @scenario "A workflow HTTP call never reaches a link-local address"
func TestExecute_ACredentialedCrossOriginRedirectIsRefusedBeforeAnyLookup(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://slow.example/next", http.StatusFound)
	}))
	defer srv.Close()
	release := make(chan struct{})
	defer close(release)
	var calls int

	exec := httpblock.New(httpblock.Options{SSRF: httpblock.SSRFOptions{AllowLocal: true, Resolver: stallingResolver(&calls, release)}})
	_, err := exec.Execute(context.Background(), httpblock.Request{
		Method: http.MethodGet, URL: srv.URL + "/start", Headers: map[string]string{"Authorization": "Bearer t"},
	})
	require.ErrorIs(t, err, httpblock.ErrCrossOriginRedirect)
	assert.Zero(t, calls, "the redirect target is never looked up")
}

// @scenario "A workflow HTTP call to a name that does not resolve is refused like a private address"
func TestSSRF_AnUnresolvableNameIsRefusedLikeAPrivateOneWhenLocalCallsAreBlocked(t *testing.T) {
	logger, logs := observedLogs()
	opts := httpblock.SSRFOptions{
		Logger: logger,
		Resolver: func(host string) ([]net.IP, error) {
			if host == "internal.example.com" {
				return []net.IP{net.ParseIP("10.0.5.3")}, nil
			}
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		},
	}

	private := httpblock.CheckURL("http://internal.example.com/x", opts)
	unresolvable := httpblock.CheckURL("http://nowhere.example.com/x", opts)
	require.ErrorIs(t, private, httpblock.ErrSSRFBlocked)
	require.ErrorIs(t, unresolvable, httpblock.ErrSSRFBlocked)
	assert.Equal(t, private.Error(), unresolvable.Error())

	_, dialErr := httpblock.SafeDialer(opts)(context.Background(), "tcp", "nowhere.example.com:80")
	require.ErrorIs(t, dialErr, httpblock.ErrSSRFBlocked)
	assert.Equal(t, "ssrf_blocked", dialErr.Error(), "the resolver's message never reaches the author")

	reasons := map[string]bool{}
	for _, entry := range logs.FilterMessage("ssrf_refused").All() {
		reasons[entry.ContextMap()["reason"].(string)] = true
	}
	assert.True(t, reasons["unresolvable_host"], "the reason stays in the log")
}

// @scenario "A workflow HTTP call to a name that does not resolve is refused like a private address"
func TestSSRF_AnUnresolvableNameKeepsTheResolverErrorWhenLocalCallsAreAllowed(t *testing.T) {
	opts := httpblock.SSRFOptions{
		AllowLocal: true,
		Resolver: func(host string) ([]net.IP, error) {
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		},
	}

	require.NoError(t, httpblock.CheckURL("http://nowhere.example.com/x", opts))
	_, err := httpblock.SafeDialer(opts)(context.Background(), "tcp", "nowhere.example.com:80")
	require.Error(t, err)
	require.NotErrorIs(t, err, httpblock.ErrSSRFBlocked)
	assert.Contains(t, err.Error(), "no such host")
}

// @scenario "A workflow HTTP call to a name that does not resolve is refused like a private address"
func TestSSRF_ATransientLookupFailureIsNotCalledARefusal(t *testing.T) {
	opts := httpblock.SSRFOptions{
		Resolver: func(host string) ([]net.IP, error) {
			return nil, &net.DNSError{Err: "server misbehaving", Name: host, IsTemporary: true}
		},
	}

	require.NoError(t, httpblock.CheckURL("http://flaky.example.com/x", opts), "left to fail at the connection")
	_, err := httpblock.SafeDialer(opts)(context.Background(), "tcp", "flaky.example.com:80")
	require.Error(t, err)
	require.NotErrorIs(t, err, httpblock.ErrSSRFBlocked)
}
