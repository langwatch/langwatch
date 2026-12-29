// Package egress is the gateway's one rule for calling a customer-configured
// host: which resolved addresses it may reach (BLOCK_LOCAL_HTTP_CALLS and
// ALLOWED_PROXY_HOSTS over pkg/ssrf), the dialer that resolves once and
// connects only to an address it checked, and the CONNECT proxy that gives
// Bifrost's provider clients that same dialer. Provider and A2A calls share it.
package egress

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strings"
	"time"

	"github.com/langwatch/langwatch/pkg/ssrf"
)

// ErrBlocked is what every refused address matches with errors.Is, and the
// one message every refusal carries.
var ErrBlocked = errors.New("customer endpoint address is not allowed")

// blockedError is one refusal. It reads as ErrBlocked whatever the reason, so
// a caller cannot learn whether a name resolved or where to; the reason is for
// the log only (RefusalReason).
type blockedError struct{ reason string }

func (blockedError) Error() string { return ErrBlocked.Error() }

func (blockedError) Is(target error) bool { return target == ErrBlocked }

// Refuse is the refusal for reason, matching ErrBlocked and worded as it.
func Refuse(reason string) error { return blockedError{reason: reason} }

// RefusalReason is why err refused an address, for the log; "" when err is
// not a refusal.
func RefusalReason(err error) string {
	var refused blockedError
	if errors.As(err, &refused) {
		return refused.reason
	}
	return ""
}

// Policy is the egress setting: BlockLocal refuses non-public addresses, and
// an exact allowlisted host (or IP) may still reach one.
type Policy struct {
	BlockLocal bool
	allowed    map[string]struct{}
	lookup     ssrf.Lookup
	proxy      *OutboundProxy
}

// NewPolicy builds a policy from BLOCK_LOCAL_HTTP_CALLS and ALLOWED_PROXY_HOSTS.
func NewPolicy(blockLocal bool, allowedHosts []string) Policy {
	policy := Policy{BlockLocal: blockLocal, allowed: make(map[string]struct{}, len(allowedHosts))}
	for _, host := range allowedHosts {
		if host = NormalizeHost(host); host != "" {
			policy.allowed[host] = struct{}{}
		}
	}
	return policy
}

// WithLookup replaces the system resolver the dialer uses (tests).
func (p Policy) WithLookup(lookup ssrf.Lookup) Policy {
	p.lookup = lookup
	return p
}

// NormalizeHost is the spelling hosts are compared in.
func NormalizeHost(host string) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
}

// Allowlisted reports whether host is an exact ALLOWED_PROXY_HOSTS entry.
func (p Policy) Allowlisted(host string) bool {
	_, ok := p.allowed[NormalizeHost(host)]
	return ok
}

// AddressError judges one literal or resolved address for host, the name
// (or literal) the URL gives. Only that host is matched against the
// allowlist, never the address it resolves to: listing an IP must not admit
// every name that points at it.
func (p Policy) AddressError(ip net.IP, host string) error {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return Refuse("unparseable_address")
	}
	return p.addrError(addr, NormalizeHost(host))
}

// addrError maps an address onto pkg/ssrf. Cloud metadata, unspecified and
// link-local addresses are refused even when allowlisted. Other non-public
// addresses are refused when BlockLocal and not allowlisted. Loopback needs
// more: a loopback name or the allowlist, else a public name rebound to
// 127.0.0.1 reaches this pod's own listeners with local calls allowed.
func (p Policy) addrError(addr netip.Addr, host string) error {
	addr = addr.Unmap()
	allowlisted := host != "" && p.Allowlisted(host)
	switch ssrf.Classify(addr) {
	case ssrf.CategoryGlobal:
		return nil
	case ssrf.CategoryMetadata:
		return Refuse("metadata_endpoint")
	case ssrf.CategorySpecial:
		return p.specialAddrError(addr, host, allowlisted)
	}
	return nil
}

// specialAddrError judges a non-public address that is not cloud metadata.
func (p Policy) specialAddrError(addr netip.Addr, host string, allowlisted bool) error {
	switch {
	case addr.IsUnspecified() || addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast():
		return Refuse("reserved_address")
	case allowlisted:
		return nil
	case p.BlockLocal:
		return Refuse("private_address")
	case addr.IsLoopback() && !ssrf.NamesLoopback(host):
		return Refuse("loopback_through_name")
	}
	return nil
}

// CheckDial applies the policy to the resolved "ip:port" a dial connects to.
// dialHost is the name or literal the URL gives; empty means the URL gave
// the address itself.
func (p Policy) CheckDial(address, dialHost string) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return Refuse("invalid_address")
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return Refuse("invalid_address")
	}
	if dialHost == "" {
		dialHost = host
	}
	return p.addrError(addr, NormalizeHost(dialHost))
}

// check judges every address one dial resolved.
func (p Policy) check(host string, addrs []netip.Addr) error {
	if len(addrs) == 0 {
		return Refuse("unresolvable_host")
	}
	host = NormalizeHost(strings.Trim(host, "[]"))
	for _, addr := range addrs {
		if err := p.addrError(addr, host); err != nil {
			return err
		}
	}
	return nil
}

// Dialer resolves each dial once, judges every address against the policy,
// and connects only to an address it judged (ssrf.PinnedDialer), or through
// the policy's outbound proxy.
type Dialer struct {
	pinned  ssrf.PinnedDialer
	policy  Policy
	timeout time.Duration
}

// Dialer builds the pinned, policy-checking dialer for this policy.
func (p Policy) Dialer(timeout time.Duration) Dialer {
	return Dialer{policy: p, timeout: timeout, pinned: ssrf.PinnedDialer{
		Dialer: &net.Dialer{Timeout: timeout, KeepAlive: 30 * time.Second},
		Lookup: p.dialLookup(),
		Check:  p.check,
	}}
}

// dialLookup is the resolver a dial uses. With BlockLocal a name that does not
// resolve is the same refusal a private address gets, so the answer never says
// which it was; a cancelled dial or a resolver outage keeps its own error.
func (p Policy) dialLookup() ssrf.Lookup {
	lookup := p.lookup
	if lookup == nil {
		lookup = ssrf.SystemLookup
	}
	if !p.BlockLocal {
		return lookup
	}
	return func(ctx context.Context, host string) ([]netip.Addr, error) {
		addrs, err := lookup(ctx, host)
		if err != nil && ctx.Err() == nil && ssrf.NameNotFound(err) {
			return nil, Refuse("unresolvable_host")
		}
		return addrs, err
	}
}

// DialContext dials address, refusing it when the policy does not allow an
// address it resolves to.
func (d Dialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	if d.timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, d.timeout)
		defer cancel()
	}
	proxyURL, inside, err := d.proxyForDial(ctx, address)
	if err != nil {
		return nil, err
	}
	if proxyURL != nil {
		return d.tunnel(ctx, proxyURL, address)
	}
	pinned := d.pinned
	if len(inside) > 0 {
		pinned.Lookup = func(context.Context, string) ([]netip.Addr, error) { return inside, nil }
	}
	return pinned.DialContext(ctx, network, address)
}
