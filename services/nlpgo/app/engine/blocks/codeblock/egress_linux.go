//go:build linux

// Where a code block's network traffic may go.
//
// The runner refuses every IP socket to user code with a seccomp filter, so no
// API (socket module, ctypes, a child process) can open one. What user code
// may still reach, it reaches through this proxy: the runner's socket module
// asks here for a destination, and the engine dials it with the same
// address-pinned policy the HTTP block uses, so link-local, metadata, private,
// loopback and cluster addresses are refused after DNS, whatever name was given.
package codeblock

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
)

// egressLineLimit caps the destination line a peer may send; a longer one is
// refused without being read to its end.
const egressLineLimit = 512

// Each proxied connection holds two descriptors in the engine, which every run
// shares, so one run may hold egressPerRunLimit and all runs egressTotalLimit.
// A run is known by a token the engine hands it in its payload, which nothing
// the run does can change, and its connections close when it ends.
const (
	egressPerRunLimit = 256
	egressTotalLimit  = 2048
)

// egressRequestBudget bounds the time a peer may take to name its destination.
const egressRequestBudget = 10 * time.Second

type egressProxy struct {
	name     string
	listener *net.UnixListener
	dial     dialFunc
	// endpoint is the LangWatch address a run lends its slot to call.
	endpoint string

	mu    sync.Mutex
	runs  map[string]*egressRun
	total int
}

// egressRun is one execution's open connections, both ends of each.
type egressRun struct {
	conns map[net.Conn]struct{}
	count int
	slot  *runSlot
}

// egressPolicy is the destination policy of a code block, the operator's own
// HTTP-block policy: public addresses, private ones where the operator allows
// local calls, and the hosts the operator named. Without that permission only
// globally routable addresses pass. The run's LangWatch endpoint is admitted
// separately, on its own host and port only.
func egressPolicy(opts Options, extraHosts ...string) httpblock.SSRFOptions {
	hosts := append(append([]string{}, opts.EgressAllowedHosts...), extraHosts...)
	return httpblock.SSRFOptions{
		AllowedHosts:     hosts,
		AllowLocal:       opts.EgressAllowLocal,
		StrictPublicOnly: opts.EgressStrictPublicOnly || !opts.EgressAllowLocal,
		Logger:           opts.Logger,
	}
}

// endpointAddress is the host and port of the sandbox endpoint, or "" when
// there is none to admit.
func endpointAddress(endpoint string) (host, address string) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" {
		return "", ""
	}
	port := u.Port()
	if port == "" {
		port = "80"
		if u.Scheme == "https" {
			port = "443"
		}
	}
	// The runner sends the port as a number, so "05560" is compared as "5560".
	if number, err := strconv.ParseUint(port, 10, 16); err == nil {
		port = strconv.FormatUint(number, 10)
	}
	return u.Hostname(), net.JoinHostPort(u.Hostname(), port)
}

// dialerFor routes the sandbox endpoint's own address through a policy that
// admits it, every other destination through the operator's, and none to the
// Lambda runtime API (runtimeAPI, "" off Lambda).
func dialerFor(opts Options, runtimeAPI string) dialFunc {
	general := httpblock.SafeDialer(egressPolicy(opts))
	host, address := endpointAddress(opts.SandboxEndpoint)
	if host == "" {
		return refuseRuntimeAPI(general, runtimeAPI)
	}
	endpoint := httpblock.SafeDialer(egressPolicy(opts, host))
	return refuseRuntimeAPI(func(ctx context.Context, network, addr string) (net.Conn, error) {
		if strings.EqualFold(addr, address) {
			return endpoint(ctx, network, addr)
		}
		return general(ctx, network, addr)
	}, runtimeAPI)
}

func newEgressProxy(opts Options, runtimeAPI string) (*egressProxy, error) {
	suffix, err := newRunToken()
	if err != nil {
		return nil, err
	}
	name := fmt.Sprintf("nlpgo-egress-%d-%s", os.Getpid(), suffix)
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: "@" + name, Net: "unix"})
	if err != nil {
		return nil, fmt.Errorf("codeblock: egress proxy: %w", err)
	}
	_, endpoint := endpointAddress(opts.SandboxEndpoint)
	proxy := &egressProxy{
		name:     name,
		listener: listener,
		dial:     dialerFor(opts, runtimeAPI),
		endpoint: endpoint,
		runs:     map[string]*egressRun{},
	}
	go proxy.serve()
	return proxy, nil
}

func (p *egressProxy) socketName() string {
	if p == nil {
		return ""
	}
	return p.name
}

func (p *egressProxy) close() {
	if p != nil {
		_ = p.listener.Close()
	}
}

func (p *egressProxy) serve() {
	for {
		conn, err := p.listener.AcceptUnix()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			time.Sleep(acceptRetryPause)
			continue
		}
		go p.handle(conn)
	}
}

// openRun registers an execution and returns its token and the call that
// ends it, closing every connection it still holds.
func (p *egressProxy) openRun(slot *runSlot) (token string, end func(), err error) {
	if p == nil {
		return "", func() {}, nil
	}
	if token, err = newRunToken(); err != nil {
		return "", nil, err
	}
	p.mu.Lock()
	p.runs[token] = &egressRun{conns: map[net.Conn]struct{}{}, slot: slot}
	p.mu.Unlock()
	return token, func() {
		p.mu.Lock()
		run := p.runs[token]
		delete(p.runs, token)
		open := make([]net.Conn, 0, len(run.conns))
		for conn := range run.conns {
			open = append(open, conn)
		}
		p.mu.Unlock()
		for _, conn := range open {
			_ = conn.Close()
		}
	}, nil
}

// admit counts a connection against its run and the engine, or refuses it:
// an unknown token, a run at its share, or an engine at its limit.
func (p *egressProxy) admit(token string, conns ...net.Conn) (release func(), ok bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	run := p.runs[token]
	if run == nil || run.count >= egressPerRunLimit || p.total >= egressTotalLimit {
		return nil, false
	}
	p.total++
	run.count++
	for _, conn := range conns {
		run.conns[conn] = struct{}{}
	}
	return func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.total--
		run.count--
		for _, conn := range conns {
			delete(run.conns, conn)
		}
	}, true
}

// handle reads one "token host:port" line, answers OK or ERR, and joins the
// two ends until either side or the run ends.
func (p *egressProxy) handle(conn *net.UnixConn) {
	defer func() { _ = conn.Close() }()
	_ = conn.SetReadDeadline(time.Now().Add(egressRequestBudget))
	reader := bufio.NewReaderSize(conn, egressLineLimit)
	line, err := reader.ReadSlice('\n')
	if err != nil {
		return
	}
	_ = conn.SetReadDeadline(time.Time{})
	token, address, _ := strings.Cut(strings.TrimSpace(string(line)), " ")
	release, admitted := p.admit(token, conn)
	if !admitted {
		_, _ = conn.Write([]byte("ERR busy\n"))
		return
	}
	defer release()
	target, err := p.dial(context.Background(), "tcp", address)
	if err != nil {
		reply := "ERR unreachable\n"
		if errors.Is(err, httpblock.ErrSSRFBlocked) {
			reply = "ERR blocked\n"
		}
		_, _ = conn.Write([]byte(reply))
		return
	}
	defer func() { _ = target.Close() }()
	run := p.hold(token, target)
	if run == nil {
		return
	}
	if strings.EqualFold(address, p.endpoint) {
		defer run.slot.lend()()
	}
	if _, err := conn.Write([]byte("OK\n")); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(target, reader); closeWrite(target); done <- struct{}{} }()
	go func() { _, _ = io.Copy(conn, target); _ = conn.CloseWrite(); done <- struct{}{} }()
	<-done
	<-done
}

// hold adds a dialed target to its run, so the run's end closes it; nil when
// the run ended while the dial was in flight.
func (p *egressProxy) hold(token string, target net.Conn) *egressRun {
	p.mu.Lock()
	defer p.mu.Unlock()
	run := p.runs[token]
	if run == nil {
		return nil
	}
	run.conns[target] = struct{}{}
	return run
}

func closeWrite(c net.Conn) {
	if tcp, ok := c.(*net.TCPConn); ok {
		_ = tcp.CloseWrite()
	}
}
