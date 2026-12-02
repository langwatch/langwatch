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
	"time"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
)

// egressLineLimit caps the destination line a peer may send; a longer one is
// refused without being read to its end.
const egressLineLimit = 512

// egressDrainGrace is how long a target may keep answering after the runner
// has stopped sending, so a run that ended does not hold a descriptor open.
const egressDrainGrace = time.Minute

// egressRequestBudget bounds the time a peer may take to name its destination.
const egressRequestBudget = 10 * time.Second

type egressProxy struct {
	name     string
	listener *net.UnixListener
	dial     func(ctx context.Context, network, addr string) (net.Conn, error)
}

// egressPolicy is the destination policy of a code block: globally routable
// addresses only, plus the hosts the operator named and the LangWatch
// endpoint the run was given.
func egressPolicy(opts Options) httpblock.SSRFOptions {
	hosts := append([]string{}, opts.EgressAllowedHosts...)
	if u, err := url.Parse(opts.SandboxEndpoint); err == nil && u.Hostname() != "" {
		hosts = append(hosts, u.Hostname())
	}
	return httpblock.SSRFOptions{AllowedHosts: hosts, StrictPublicOnly: true, Logger: opts.Logger}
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
	proxy := &egressProxy{name: name, listener: listener, dial: httpblock.SafeDialer(egressPolicy(opts))}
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

// handle reads one "host:port" line, answers OK or ERR, and joins the two ends.
func (p *egressProxy) handle(conn *net.UnixConn) {
	defer func() { _ = conn.Close() }()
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
