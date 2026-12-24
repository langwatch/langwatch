//go:build linux

package codeblock_test

// Where a code block's network traffic may go. The refusal is made by the
// kernel (a seccomp filter on socket creation) and by the engine's own
// dialer, not by anything the interpreter could unload.
//
// Spec: specs/nlp-go/code-block.feature

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

const dialsFrom = "import socket\n" +
	"def execute(target: str):\n" +
	"    host, port = target.rsplit(':', 1)\n" +
	"    host = host.strip('[]')\n" +
	"    try:\n" +
	"        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)\n" +
	"        s.settimeout(3)\n" +
	"        s.connect((host, int(port)))\n" +
	"        return {'result': 'connected'}\n" +
	"    except Exception as e:\n" +
	"        return {'result': 'refused: ' + type(e).__name__}\n"

const rawSocketFrom = "import ctypes, errno\n" +
	"def execute():\n" +
	"    libc = ctypes.CDLL(None, use_errno=True)\n" +
	"    out = {}\n" +
	"    for name, family in (('inet', 2), ('inet6', 10), ('packet', 17), ('netlink', 16)):\n" +
	"        fd = libc.socket(family, 1, 0)\n" +
	"        out[name] = 'open' if fd >= 0 else errno.errorcode.get(ctypes.get_errno(), '?')\n" +
	"    return out\n"

func runCode(t *testing.T, opts codeblock.Options, code string, inputs map[string]any, outputs ...string) *codeblock.Result {
	t.Helper()
	requirePython(t)
	e, err := codeblock.New(opts)
	require.NoError(t, err)
	res, err := e.Execute(context.Background(), codeblock.Request{Code: code, Inputs: inputs, DeclaredOutputs: outputs})
	require.NoError(t, err)
	require.Nil(t, res.Error, "unexpected error %+v", res.Error)
	return res
}

// @scenario "a code block cannot open a socket to a loopback or private address"
func TestCodeBlock_RefusesLoopbackSocket(t *testing.T) {
	var accepted atomic.Int32
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer l.Close()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			accepted.Add(1)
			_ = c.Close()
		}
	}()

	res := runCode(t, codeblock.Options{}, dialsFrom, map[string]any{"target": l.Addr().String()}, "result")
	assert.Contains(t, res.Outputs["result"], "refused")
	assert.Zero(t, accepted.Load(), "the listener must never see a connection")
}

// @scenario "a code block cannot open a socket to the instance metadata address"
func TestCodeBlock_RefusesMetadataAddress(t *testing.T) {
	for _, target := range []string{"169.254.169.254:80", "10.0.0.1:80", "[fd00:ec2::254]:80", "metadata.google.internal:80"} {
		res := runCode(t, codeblock.Options{}, dialsFrom, map[string]any{"target": target}, "result")
		assert.Equal(t, "refused: PermissionError", res.Outputs["result"], target)
	}
}

// @scenario "a code block cannot create an IP socket by any API"
func TestCodeBlock_RefusesRawIPSockets(t *testing.T) {
	res := runCode(t, codeblock.Options{}, rawSocketFrom, nil, "inet", "inet6", "packet", "netlink")
	for _, family := range []string{"inet", "inet6", "packet", "netlink"} {
		assert.Equal(t, "EPERM", res.Outputs[family], family)
	}
}

// @scenario "a code block reaches the LangWatch endpoint it was given"
func TestCodeBlock_ReachesItsLangWatchEndpoint(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("hello")) }))
	defer srv.Close()
	code := "import urllib.request\n" +
		"def execute(url: str):\n" +
		"    return {'body': urllib.request.urlopen(url, timeout=5).read().decode()}\n"
	res := runCode(t, codeblock.Options{SandboxEndpoint: srv.URL}, code, map[string]any{"url": srv.URL}, "body")
	assert.Equal(t, "hello", res.Outputs["body"])
}

// @scenario "a process a code block starts is held to the same network rules"
func TestCodeBlock_ChildProcessesAreHeldToTheSameRules(t *testing.T) {
	code := "import subprocess, sys\n" +
		"def execute():\n" +
		"    raw = subprocess.run([sys.executable, '-I', '-c', 'import ctypes;print(ctypes.CDLL(None,use_errno=True).socket(2,1,0))'], capture_output=True, text=True)\n" +
		"    return {'raw': raw.stdout.strip()}\n"
	res := runCode(t, codeblock.Options{}, code, nil, "raw")
	assert.Equal(t, "-1", res.Outputs["raw"])
}

// @scenario "a code block reaches a host the operator allow-listed"
func TestCodeBlock_AcceptsBytesHostnames(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("hi")) }))
	defer srv.Close()
	code := "import socket\n" +
		"def execute(port: int):\n" +
		"    info = socket.getaddrinfo(b'127.0.0.1', port)\n" +
		"    s = socket.create_connection((b'127.0.0.1', port), timeout=5)\n" +
		"    s.sendall(b'GET / HTTP/1.0\\r\\n\\r\\n')\n" +
		"    body = b''\n" +
		"    while chunk := s.recv(4096):\n" +
		"        body += chunk\n" +
		"    return {'ok': body.endswith(b'hi'), 'n': len(info)}\n"
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	n, _ := strconv.Atoi(port)
	res := runCode(t, codeblock.Options{EgressAllowedHosts: []string{"127.0.0.1"}}, code, map[string]any{"port": n}, "ok", "n")
	assert.Equal(t, true, res.Outputs["ok"])
}

// @scenario "a code block reaches the LangWatch endpoint it was given"
func TestCodeBlock_EndpointIsAdmittedOnlyOnItsOwnPort(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	defer srv.Close()
	other, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer other.Close()
	res := runCode(t, codeblock.Options{SandboxEndpoint: srv.URL}, dialsFrom, map[string]any{"target": other.Addr().String()}, "result")
	assert.Equal(t, "refused: PermissionError", res.Outputs["result"])
}

// @scenario "one code block cannot hold more than its share of the engine's connections"
func TestCodeBlock_ConnectionsPerRunAreCapped(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer l.Close()
	held := make(chan net.Conn, 512)
	defer func() {
		for {
			select {
			case c := <-held:
				_ = c.Close()
			default:
				return
			}
		}
	}()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			held <- c
		}
	}()
	code := "import socket, errno\n" +
		"def execute(target: str):\n" +
		"    host, port = target.rsplit(':', 1)\n" +
		"    keep, refusal = [], 'none'\n" +
		"    for _ in range(400):\n" +
		"        try:\n" +
		"            keep.append(socket.create_connection((host, int(port)), timeout=5))\n" +
		"        except OSError as e:\n" +
		"            refusal = errno.errorcode.get(e.errno, str(e.errno))\n" +
		"            break\n" +
		"    return {'held': len(keep), 'refusal': refusal}\n"
	res := runCode(t, codeblock.Options{EgressAllowedHosts: []string{"127.0.0.1"}}, code, map[string]any{"target": l.Addr().String()}, "held", "refusal")
	assert.InDelta(t, 256, res.Outputs["held"], 0)
	assert.Equal(t, "EMFILE", res.Outputs["refusal"])
}

// @scenario "one code block cannot hold more than its share of the engine's connections"
func TestCodeBlock_ConnectionsCloseWhenTheRunEnds(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer l.Close()
	accepted := make(chan net.Conn, 1)
	go func() {
		if c, err := l.Accept(); err == nil {
			accepted <- c
		}
	}()
	// The block leaves a connection open in a process that outlives nothing
	// it can see: the engine still closes it when the run returns.
	code := "import socket\n" +
		"KEEP = []\n" +
		"def execute(target: str):\n" +
		"    host, port = target.rsplit(':', 1)\n" +
		"    KEEP.append(socket.create_connection((host, int(port)), timeout=5))\n" +
		"    return {'ok': True}\n"
	runCode(t, codeblock.Options{EgressAllowedHosts: []string{"127.0.0.1"}}, code, map[string]any{"target": l.Addr().String()}, "ok")
	c := <-accepted
	defer c.Close()
	require.NoError(t, c.SetReadDeadline(time.Now().Add(3*time.Second)))
	_, err = c.Read(make([]byte, 1))
	assert.ErrorIs(t, err, io.EOF, "the run's connection must be closed once the run returns")
}

// @scenario "a code block cannot open a socket to a loopback or private address"
func TestCodeBlock_ProxyRefusesAConnectionWithoutARunToken(t *testing.T) {
	code := "import socket, os\n" +
		"def execute():\n" +
		"    names = [l.split()[-1] for l in open('/proc/net/unix') if '@nlpgo-egress-' in l]\n" +
		"    if not names:\n" +
		"        return {'reply': 'no proxy visible'}\n" +
		"    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)\n" +
		"    s.connect('\\0' + names[0][1:])\n" +
		"    s.sendall(b'forged-token 127.0.0.1:9\\n')\n" +
		"    return {'reply': s.recv(64).decode().strip()}\n"
	res := runCode(t, codeblock.Options{EgressAllowedHosts: []string{"127.0.0.1"}}, code, nil, "reply")
	assert.Equal(t, "ERR busy", res.Outputs["reply"])
}

// @scenario "with local calls allowed, a code block reaches the operator's own network but never metadata"
func TestCodeBlock_AllowLocalReachesPrivateHostsButNotMetadata(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer l.Close()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	opts := codeblock.Options{EgressAllowLocal: true}
	local := runCode(t, opts, dialsFrom, map[string]any{"target": l.Addr().String()}, "result")
	assert.Equal(t, "connected", local.Outputs["result"])
	metadata := runCode(t, opts, dialsFrom, map[string]any{"target": "169.254.169.254:80"}, "result")
	assert.Equal(t, "refused: PermissionError", metadata.Outputs["result"])
}

// @scenario "with local calls allowed, a code block reaches the operator's own network but never metadata"
func TestCodeBlock_StrictModeWinsOverAllowLocal(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer l.Close()
	opts := codeblock.Options{EgressAllowLocal: true, EgressStrictPublicOnly: true}
	res := runCode(t, opts, dialsFrom, map[string]any{"target": l.Addr().String()}, "result")
	assert.Equal(t, "refused: PermissionError", res.Outputs["result"])
}
