package codeblock

import (
	"context"
	"net"
	"net/netip"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
)

// dialFunc is how the egress proxy reaches a destination.
type dialFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// literalRuntimeAPI is the runtime API endpoint with its host resolved to an
// address, which is what the runner's fence compares connections with. An
// endpoint already literal, or one that does not resolve, is returned as is:
// the runner refuses a name, so such a run fails closed.
func literalRuntimeAPI(ctx context.Context, address string) string {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return address
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return address
	}
	addrs, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil || len(addrs) == 0 {
		return address
	}
	return net.JoinHostPort(addrs[0].Unmap().String(), port)
}

// runtimeAPIGuard says whether a destination is the Lambda runtime API: its
// port at a loopback or unspecified address, or at the address it names.
type runtimeAPIGuard struct {
	port int
	api  netip.Addr
}

func newRuntimeAPIGuard(address string) (runtimeAPIGuard, bool) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return runtimeAPIGuard{}, false
	}
	number, err := net.DefaultResolver.LookupPort(context.Background(), "tcp", port)
	if err != nil {
		return runtimeAPIGuard{}, false
	}
	api, _ := netip.ParseAddr(host)
	return runtimeAPIGuard{port: number, api: api.Unmap()}, true
}

func (g runtimeAPIGuard) names(ip netip.Addr, port int) bool {
	ip = ip.Unmap()
	return port == g.port && (ip.IsLoopback() || ip.IsUnspecified() || ip == g.api)
}

// refuseRuntimeAPI wraps dial so the egress proxy never reaches the runtime
// API, whatever the operator's allow-list admits: a destination that resolves
// to it is refused before the dial, and a connection that lands on it anyway
// (a name that resolved differently the second time) is closed unused.
func refuseRuntimeAPI(dial dialFunc, runtimeAPI string) dialFunc {
	guard, ok := newRuntimeAPIGuard(runtimeAPI)
	if !ok {
		return dial
	}
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if guard.resolvesToAPI(ctx, addr) {
			return nil, httpblock.ErrSSRFBlocked
		}
		conn, err := dial(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		if remote, ok := conn.RemoteAddr().(*net.TCPAddr); ok && guard.names(remote.AddrPort().Addr(), remote.Port) {
			_ = conn.Close()
			return nil, httpblock.ErrSSRFBlocked
		}
		return conn, nil
	}
}

// resolvesToAPI reports whether addr ("host:port") names the runtime API by
// any of the addresses its host resolves to. One that cannot be read is left
// to the dial, which fails on it too.
func (g runtimeAPIGuard) resolvesToAPI(ctx context.Context, addr string) bool {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	number, err := net.DefaultResolver.LookupPort(ctx, "tcp", port)
	if err != nil || number != g.port {
		return false
	}
	addrs, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return false
	}
	for _, ip := range addrs {
		if g.names(ip, number) {
			return true
		}
	}
	return false
}
