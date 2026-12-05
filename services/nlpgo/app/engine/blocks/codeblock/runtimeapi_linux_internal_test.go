//go:build linux

package codeblock

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/httpblock"
)

// landedConn is a dialed connection that reports where it landed.
type landedConn struct {
	net.Conn
	remote *net.TCPAddr
	closed bool
}

func (c *landedConn) RemoteAddr() net.Addr { return c.remote }
func (c *landedConn) Close() error         { c.closed = true; return nil }

// @scenario "the egress proxy never dials the Lambda runtime API, whatever the allow-list admits"
func TestTheEgressProxyRefusesTheRuntimeAPIBeforeItDials(t *testing.T) {
	cases := []struct {
		addr    string
		refused bool
	}{
		{"127.0.0.1:9001", true},
		{"localhost:9001", true},
		{"0.0.0.0:9001", true},
		{"[::ffff:127.0.0.1]:9001", true},
		{"[::1]:9001", true},
		{"127.0.0.2:9001", true},
		{"127.0.0.1:9002", false},
		{"192.0.2.10:9001", false},
	}
	for _, tc := range cases {
		t.Run(tc.addr, func(t *testing.T) {
			dialed := false
			dial := refuseRuntimeAPI(func(context.Context, string, string) (net.Conn, error) {
				dialed = true
				return nil, errors.New("not dialed in this test")
			}, "127.0.0.1:9001")
			_, err := dial(context.Background(), "tcp", tc.addr)
			if tc.refused {
				require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
				assert.False(t, dialed, "the runtime API must be refused before any dial")
				return
			}
			assert.True(t, dialed, "any other destination is left to the operator's policy")
		})
	}
}

// @scenario "the egress proxy never dials the Lambda runtime API, whatever the allow-list admits"
func TestTheEgressProxyClosesAConnectionThatLandedOnTheRuntimeAPI(t *testing.T) {
	landed := &landedConn{remote: net.TCPAddrFromAddrPort(netip.MustParseAddrPort("127.0.0.1:9001"))}
	dial := refuseRuntimeAPI(func(context.Context, string, string) (net.Conn, error) {
		return landed, nil
	}, "127.0.0.1:9001")
	_, err := dial(context.Background(), "tcp", "rebound.invalid:9001")
	require.ErrorIs(t, err, httpblock.ErrSSRFBlocked)
	assert.True(t, landed.closed, "a name that resolved to the runtime API at dial time is closed unused")
}

func TestOffLambdaTheEgressProxyDialsAsBefore(t *testing.T) {
	dialed := false
	dial := refuseRuntimeAPI(func(context.Context, string, string) (net.Conn, error) {
		dialed = true
		return nil, errors.New("not dialed in this test")
	}, "")
	_, _ = dial(context.Background(), "tcp", "127.0.0.1:9001")
	assert.True(t, dialed)
}

// @scenario "a runtime API endpoint given by name is fenced at the address it resolves to"
func TestTheExecutorHandsTheRunnerTheRuntimeAPIAsAnAddress(t *testing.T) {
	t.Setenv(lambdaRuntimeAPIEnv, "localhost:9001")
	exe, err := New(Options{Python: "python3"})
	require.NoError(t, err)
	// runtimeAPI is what the payload carries as fence_runtime_api.
	host, port, err := net.SplitHostPort(exe.runtimeAPI)
	require.NoError(t, err)
	addr, err := netip.ParseAddr(host)
	require.NoError(t, err, "the runner is handed an address, not %q", exe.runtimeAPI)
	assert.True(t, addr.IsLoopback())
	assert.Equal(t, "9001", port)
}

// @scenario "a runtime API endpoint given by name is fenced at the address it resolves to"
func TestARuntimeAPIEndpointGivenByNameReachesTheRunnerAsAnAddress(t *testing.T) {
	host, port, err := net.SplitHostPort(literalRuntimeAPI(context.Background(), "localhost:9001"))
	require.NoError(t, err)
	addr, err := netip.ParseAddr(host)
	require.NoError(t, err, "the runner compares connections with a literal address")
	assert.True(t, addr.IsLoopback())
	assert.Equal(t, "9001", port)
	assert.Equal(t, "127.0.0.1:9001", literalRuntimeAPI(context.Background(), "127.0.0.1:9001"))
}

// @scenario "on AWS Lambda, a readable interpreter disables code blocks"
func TestAFencedEngineRefusesAReadableInterpreter(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("no python3 on this host")
	}
	exposure := fencedInterpreterExposure(python, true)
	assert.Contains(t, exposure, "cannot keep user code off the Lambda runtime API")
	resolvedPython, err := filepath.EvalSymlinks(python)
	require.NoError(t, err)
	assert.Contains(t, exposure, resolvedPython, "the refusal names the interpreter")
	assert.Empty(t, fencedInterpreterExposure(python, false), "off Lambda a readable interpreter is fine")

	if os.Geteuid() == 0 {
		t.Skip("root reads an execute-only file, so the execute-only half needs another user")
	}
	resolved, err := filepath.EvalSymlinks(python)
	require.NoError(t, err)
	body, err := os.ReadFile(resolved)
	require.NoError(t, err)
	execOnly := filepath.Join(t.TempDir(), "python3")
	require.NoError(t, os.WriteFile(execOnly, body, 0o600)) //nolint:gosec // a copy of the interpreter this test resolved itself, in its own temp dir
	require.NoError(t, os.Chmod(execOnly, 0o111))           //nolint:gosec // execute-only is the point
	assert.Empty(t, fencedInterpreterExposure(execOnly, true), "an execute-only interpreter keeps ctypes unloaded")
}
