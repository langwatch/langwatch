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
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
)

// egressLineLimit caps the destination line a peer may send; a longer one is
// refused without being read to its end.
const egressLineLimit = 512

// egressDrainGrace is how long a target may keep answering after the runner
// has stopped sending, so a run that ended does not hold a descriptor open.
const egressDrainGrace = 10 * time.Second

// Each proxied connection holds two descriptors in the engine, which every run
// shares, so one run may hold egressPerRunLimit and all runs egressTotalLimit.
const (
	egressPerRunLimit = 256
	egressTotalLimit  = 2048
)

// egressRequestBudget bounds the time a peer may take to name its destination.
const egressRequestBudget = 10 * time.Second

type egressProxy struct {
	name     string
	listener *net.UnixListener
	dial     func(ctx context.Context, network, addr string) (net.Conn, error)

	mu    sync.Mutex
	open  map[int]int // by the peer's process group, which is its run's
	total int
}

// egressPolicy is the destination policy of a code block: globally routable
// addresses only, plus the hosts the operator named. The operator opts a
// non-public host in through the allow-list; the LangWatch endpoint the run
// was given is admitted separately, on its own host and port only.
func egressPolicy(opts Options, extraHosts ...string) httpblock.SSRFOptions {
	hosts := append(append([]string{}, opts.EgressAllowedHosts...), extraHosts...)
	return httpblock.SSRFOptions{AllowedHosts: hosts, StrictPublicOnly: true, Logger: opts.Logger}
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
	return u.Hostname(), net.JoinHostPort(u.Hostname(), port)
}

// dialerFor routes the sandbox endpoint's own address through a policy that
// admits it, and every other destination through the operator's.
func dialerFor(opts Options) func(ctx context.Context, network, addr string) (net.Conn, error) {
	general := httpblock.SafeDialer(egressPolicy(opts))
	host, address := endpointAddress(opts.SandboxEndpoint)
	if host == "" {
		return general
	}
	endpoint := httpblock.SafeDialer(egressPolicy(opts, host))
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if strings.EqualFold(addr, address) {
			return endpoint(ctx, network, addr)
		}
		return general(ctx, network, addr)
	}
}

func newEgressProxy(opts Options) (*egressProxy, error) {
	suffix, err := newRunToken()
	if err != nil {
		return nil, err
	}
	name := fmt.Sprintf("nlpgo-egress-%d-%s", os.Getpid(), suffix)
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: "@" + name, Net: "unix"})
	if err != nil {
		return nil, fmt.Errorf("codeblock: egress proxy: %w", err)
	}
	proxy := &egressProxy{name: name, listener: listener, dial: dialerFor(opts), open: map[int]int{}}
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

// admit counts a connection against its run and the engine, or refuses it.
func (p *egressProxy) admit(conn *net.UnixConn) (release func(), ok bool) {
	group := -1
	if pid, found := peerPid(conn); found {
		if pgid, err := syscall.Getpgid(pid); err == nil {
			group = pgid
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.total >= egressTotalLimit || p.open[group] >= egressPerRunLimit {
		return nil, false
	}
	p.total++
	p.open[group]++
	return func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.total--
		if p.open[group]--; p.open[group] == 0 {
			delete(p.open, group)
		}
	}, true
}

// handle reads one "host:port" line, answers OK or ERR, and joins the two ends.
func (p *egressProxy) handle(conn *net.UnixConn) {
	defer func() { _ = conn.Close() }()
	release, admitted := p.admit(conn)
	if !admitted {
		_, _ = conn.Write([]byte("ERR busy\n"))
		return
	}
	defer release()
	_ = conn.SetReadDeadline(time.Now().Add(egressRequestBudget))
	reader := bufio.NewReaderSize(conn, egressLineLimit)
	line, err := reader.ReadSlice('\n')
	if err != nil {
		return
	}
	_ = conn.SetReadDeadline(time.Time{})
	target, err := p.dial(context.Background(), "tcp", strings.TrimSpace(string(line)))
	if err != nil {
		reply := "ERR unreachable\n"
		if errors.Is(err, httpblock.ErrSSRFBlocked) {
			reply = "ERR blocked\n"
		}
		_, _ = conn.Write([]byte(reply))
		return
	}
	defer func() { _ = target.Close() }()
	if _, err := conn.Write([]byte("OK\n")); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(target, reader)
		closeWrite(target)
		_ = target.SetReadDeadline(time.Now().Add(egressDrainGrace))
		done <- struct{}{}
	}()
	go func() { _, _ = io.Copy(conn, target); _ = conn.CloseWrite(); done <- struct{}{} }()
	<-done
	<-done
}

func closeWrite(c net.Conn) {
	if tcp, ok := c.(*net.TCPConn); ok {
		_ = tcp.CloseWrite()
	}
}
