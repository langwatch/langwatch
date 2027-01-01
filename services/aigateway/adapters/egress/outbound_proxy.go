package egress

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"time"

	"go.uber.org/zap"
	"golang.org/x/net/http/httpproxy"

	"github.com/langwatch/langwatch/pkg/ssrf"
)

// ErrOutboundProxy is what a call the operator's proxy did not carry matches
// with errors.Is.
var ErrOutboundProxy = errors.New("the outbound proxy did not connect")

// ProxiedLookupTimeout bounds the local lookup of a name the proxy resolves
// itself: a closed network's resolver may never answer for a public one.
const ProxiedLookupTimeout = 5 * time.Second

// tunnelTimeout bounds connecting to the proxy and its answer to CONNECT.
const tunnelTimeout = 30 * time.Second

// OutboundProxy is the operator's HTTP proxy, from HTTPS_PROXY, HTTP_PROXY and
// NO_PROXY. It picks the way out and lifts no refusal (ADR-195).
type OutboundProxy struct {
	route  func(*url.URL) (*url.URL, error)
	logger *zap.Logger
}

// OutboundProxyFromEnvironment reads the proxy variables. It returns nil when
// none is set, and the names of those that hold no http or https proxy URL.
func OutboundProxyFromEnvironment(logger *zap.Logger) (proxy *OutboundProxy, ignored []string) {
	proxy, ignored = newOutboundProxy(httpproxy.FromEnvironment())
	if proxy != nil && logger != nil {
		proxy.logger = logger
	}
	return proxy, ignored
}

func newOutboundProxy(config *httpproxy.Config) (*OutboundProxy, []string) {
	var ignored []string
	for _, setting := range []struct {
		name  string
		value *string
	}{{"HTTPS_PROXY", &config.HTTPSProxy}, {"HTTP_PROXY", &config.HTTPProxy}} {
		if *setting.value != "" && !isHTTPProxyURL(*setting.value) {
			ignored = append(ignored, setting.name)
			*setting.value = ""
		}
	}
	if config.HTTPSProxy == "" {
		config.HTTPSProxy = config.HTTPProxy
	}
	if config.HTTPProxy == "" {
		config.HTTPProxy = config.HTTPSProxy
	}
	if config.HTTPSProxy == "" {
		return nil, ignored
	}
	// Only a CGI script's environment may not name an HTTP proxy.
	config.CGI = false
	return &OutboundProxy{route: config.ProxyFunc(), logger: zap.NewNop()}, ignored
}

// isHTTPProxyURL accepts what ProxyFunc does, "host:port" included, but SOCKS.
func isHTTPProxyURL(value string) bool {
	parsed, err := url.Parse(value)
	if err != nil || parsed.Host == "" {
		parsed, err = url.Parse("http://" + value)
	}
	return err == nil && parsed.Hostname() != "" && (parsed.Scheme == "http" || parsed.Scheme == "https")
}

// proxyFor is the proxy a target goes through, nil for a direct call. A tunnel
// is asked for by host and port, so port 80 stands for http.
func (o *OutboundProxy) proxyFor(target string) *url.URL {
	if o == nil {
		return nil
	}
	scheme := "https"
	if strings.HasSuffix(target, ":80") {
		scheme = "http"
	}
	proxyURL, err := o.route(&url.URL{Scheme: scheme, Host: target})
	if err != nil {
		return nil
	}
	return proxyURL
}

// WithOutboundProxy sends the policy's dials through proxy; nil dials directly.
func (p Policy) WithOutboundProxy(proxy *OutboundProxy) Policy {
	p.proxy = proxy
	return p
}

// Proxied reports whether a call to host goes to the outbound proxy, which
// then resolves the name itself.
func (p Policy) Proxied(host, port string) bool {
	return p.proxy.proxyFor(net.JoinHostPort(host, port)) != nil
}

// IsMetadataHost reports a cloud metadata name, refused before any lookup.
func IsMetadataHost(host string) bool {
	return host == "metadata" || host == "metadata.google.internal" ||
		host == "metadata.goog" || strings.HasSuffix(host, ".compute.internal")
}

// RefusedName is the refusal of a normalized host that no lookup may lift.
func RefusedName(host string) error {
	if IsMetadataHost(host) {
		return Refuse("metadata_endpoint")
	}
	if IsNumericHost(host) {
		return Refuse("numeric_host")
	}
	return nil
}

// IsNumericHost reports a host that is no IP address as written but that some
// proxies read as one: "2130706433", "0x7f000001", "127.1". Its last label is a
// number, which no public name has.
func IsNumericHost(host string) bool {
	host = NormalizeHost(host)
	if _, err := netip.ParseAddr(host); err == nil {
		return false
	}
	label := host[strings.LastIndex(host, ".")+1:]
	digits := "0123456789"
	if hex, isHex := strings.CutPrefix(label, "0x"); isHex {
		label, digits = "0"+hex, "0123456789abcdef"
	}
	return label != "" && strings.Trim(label, digits) == ""
}

// proxyForDial judges address as a direct dial would, then picks its way out:
// the proxy, or the judged addresses inside the network, or neither for a host
// that takes no proxy. A name nothing answers for here is the proxy's to
// resolve, a failed lookup included: a closed network's resolver often fails.
func (d Dialer) proxyForDial(ctx context.Context, address string) (*url.URL, []netip.Addr, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, nil, err
	}
	host = NormalizeHost(host)
	proxyURL := d.policy.proxy.proxyFor(net.JoinHostPort(host, port))
	if proxyURL == nil {
		return nil, nil, nil
	}
	if err := RefusedName(host); err != nil {
		return nil, nil, err
	}
	addrs, err := d.policy.resolve(ctx, host)
	if len(addrs) == 0 {
		d.policy.proxy.logFailedLookup(host, err)
		return proxyURL, nil, nil
	}
	if err := d.policy.check(host, addrs); err != nil {
		return nil, nil, err
	}
	inside := slices.DeleteFunc(slices.Clone(addrs), isOutside)
	if len(inside) > 0 {
		return nil, inside, nil
	}
	return proxyURL, nil, nil
}

func isOutside(addr netip.Addr) bool {
	return ssrf.Classify(addr.Unmap()) == ssrf.CategoryGlobal
}

// logFailedLookup tells a resolver that failed from one that knows no such name.
func (o *OutboundProxy) logFailedLookup(host string, err error) {
	if err != nil && !ssrf.NameNotFound(err) {
		o.logger.Warn("outbound_proxy_lookup_failed", zap.String("host", host), zap.Error(err))
	}
}

// resolve is host's addresses, waiting no longer than ProxiedLookupTimeout.
func (p Policy) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	if addr, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{addr}, nil
	}
	lookup := p.lookup
	if lookup == nil {
		lookup = ssrf.SystemLookup
	}
	ctx, cancel := context.WithTimeout(ctx, ProxiedLookupTimeout)
	defer cancel()
	return lookup(ctx, host)
}

// tunnel opens a CONNECT tunnel to address through the proxy. The caller has
// already put the dial timeout on ctx.
func tunnel(ctx context.Context, proxyURL *url.URL, address string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, tunnelTimeout)
	defer cancel()
	conn, err := dialProxy(ctx, proxyURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrOutboundProxy, err)
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Now()) })
	err = connectThrough(conn, proxyURL.User, address)
	if !stop() && err == nil {
		err = ctx.Err()
	}
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("%w: %w", ErrOutboundProxy, err)
	}
	return conn, nil
}

func dialProxy(ctx context.Context, proxyURL *url.URL) (net.Conn, error) {
	port := proxyURL.Port()
	if port == "" {
		port = map[string]string{"http": "80", "https": "443"}[proxyURL.Scheme]
	}
	address := net.JoinHostPort(proxyURL.Hostname(), port)
	if proxyURL.Scheme == "https" {
		return (&tls.Dialer{Config: &tls.Config{MinVersion: tls.VersionTLS12}}).DialContext(ctx, "tcp", address)
	}
	return (&net.Dialer{}).DialContext(ctx, "tcp", address)
}

// connectThrough asks an open proxy connection for a tunnel to address.
func connectThrough(conn net.Conn, user *url.Userinfo, address string) error {
	request := &http.Request{
		Method: http.MethodConnect,
		URL:    &url.URL{Opaque: address},
		Host:   address,
		Header: http.Header{},
	}
	if user != nil {
		password, _ := user.Password()
		credentials := base64.StdEncoding.EncodeToString([]byte(user.Username() + ":" + password))
		request.Header.Set("Proxy-Authorization", "Basic "+credentials)
	}
	if err := request.Write(conn); err != nil {
		return err
	}
	// The far side speaks only after the caller does, so nothing past the
	// proxy's answer is lost in this reader.
	response, err := http.ReadResponse(bufio.NewReader(conn), request)
	if err != nil {
		return err
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("it answered with status %d", response.StatusCode)
	}
	return nil
}
