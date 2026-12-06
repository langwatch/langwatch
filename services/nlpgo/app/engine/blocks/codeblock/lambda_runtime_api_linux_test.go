//go:build linux

package codeblock_test

import (
	"context"
	"net"
	"os"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// introspectionRefusal is how the runner refuses reading or tracing its guards.
const introspectionRefusal = "code blocks on AWS Lambda cannot inspect or trace the interpreter's guards"

// assertGuardStateRefused requires one refusal per guard and per attribute that
// hands over what a guard holds, and no closure on either guard.
func assertGuardStateRefused(t *testing.T, state any) {
	t.Helper()
	seen, _ := state.(map[string]any)
	for _, guard := range []string{"create_builtin", "create_dynamic"} {
		for _, attribute := range []string{"__code__", "__defaults__", "__kwdefaults__"} {
			assert.Contains(t, seen[guard+"."+attribute], "PermissionError: "+introspectionRefusal, "%s.%s: %v", guard, attribute, seen)
		}
		assert.Equal(t, "None", seen[guard+".__closure__"], "%s closes over nothing: %v", guard, seen)
	}
}

// assertExtensionRouteRefused requires the runner's own refusal of a renamed
// extension module. An interpreter with no extension module at all has no such
// route: that is reported, and fails in CI, which must exercise it.
func assertExtensionRouteRefused(t *testing.T, outcome any, withheld string) {
	t.Helper()
	if outcome == "LookupError: n/a" {
		if os.Getenv("CI") != "" {
			t.Errorf("this interpreter loads no extension module, so CI cannot exercise the renamed-extension route")
		}
		t.Logf("renamed-extension route: n/a on this interpreter")
		return
	}
	assert.Contains(t, outcome, withheld, "a renamed extension module would bring fork_exec back")
}

// acceptLog is a loopback listener that records the peer of every connection.
type acceptLog struct {
	mu    sync.Mutex
	peers []string
}

func (l *acceptLog) count() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.peers)
}

func (l *acceptLog) saw(peer string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Contains(l.peers, peer)
}

// countingListener accepts on loopback and records every connection made to it.
func countingListener(t *testing.T) (string, *acceptLog) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = ln.Close() })
	log := &acceptLog{}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			log.mu.Lock()
			log.peers = append(log.peers, conn.RemoteAddr().String())
			log.mu.Unlock()
			_ = conn.Close()
		}
	}()
	return ln.Addr().String(), log
}

// @scenario "on AWS Lambda, the runner refuses user code the usual routes to the Lambda runtime API"
// @scenario "on AWS Lambda, user code cannot run bytecode it supplies"
func TestLambdaCredentials_UserCodeCannotReachTheRuntimeAPI(t *testing.T) {
	runInLambdaSandbox(t, "lambda-runtime-api", lambdaSandbox{execOnly: true})
}

// @scenario "on AWS Lambda, the runner refuses user code the usual routes to the Lambda runtime API"
// @scenario "on AWS Lambda, user code cannot run bytecode it supplies"
func TestLambdaCredentials_UserCodeCannotReachTheRuntimeAPIUnconfined(t *testing.T) {
	runInLambdaSandbox(t, "lambda-runtime-api-unconfined", lambdaSandbox{execOnly: true})
}

// runRuntimeAPIFence stands a listener in for the runtime API, names it by
// apiHost ("127.0.0.1" as Lambda does, or a name the engine must resolve), and
// requires that no route user code takes reaches it.
func runRuntimeAPIFence(t *testing.T, apiHost string) {
	t.Helper()
	listening, reachedAPI := countingListener(t)
	other, _ := countingListener(t)
	_, otherPort, _ := net.SplitHostPort(other)
	_, apiPort, _ := net.SplitHostPort(listening)
	api := net.JoinHostPort(apiHost, apiPort)
	t.Setenv("AWS_LAMBDA_RUNTIME_API", api)

	// Loopback is allowed, so the egress proxy, where the platform offers it,
	// must refuse the API port itself rather than by the operator's policy.
	exe, err := codeblock.New(codeblock.Options{Python: os.Getenv(lambdaPythonEnv), EgressAllowedHosts: []string{"127.0.0.1"}})
	require.NoError(t, err)
	res, err := exe.Execute(context.Background(), codeblock.Request{
		Code:            runtimeAPIReach,
		Inputs:          map[string]any{"api": api, "other": otherPort},
		DeclaredOutputs: []string{"outcomes"},
		Timeout:         60 * time.Second,
	})
	require.NoError(t, err)
	require.Nil(t, res.Error, "%+v\nstderr: %s", res.Error, res.Stderr)

	outcomes, _ := res.Outputs["outcomes"].(map[string]any)
	assert.Equal(t, "reached", outcomes["other_service"], "an ordinary loopback service stays reachable")
	assert.Equal(t, "URLError", outcomes["urllib"], "urllib wraps the refusal: %v", outcomes)
	for _, route := range []string{"create_connection", "by_name", "link_local", "program", "shell", "unspecified", "disguised", "patched_parser", "mapped_unspecified"} {
		assert.Equal(t, "PermissionError", outcomes[route], "route %s: %v", route, outcomes)
	}
	if outcomes["socket_class"] == "socket" {
		assert.Equal(t, "PermissionError", outcomes["fast_open"], "fast open names its address at sendto: %v", outcomes)
	} else {
		// Routed through the egress proxy, a socket is a Unix stream that cannot send to an address at all.
		assert.NotEqual(t, "reached", outcomes["fast_open"], "fast open through the proxy: %v", outcomes)
	}
	assert.Equal(t, "AttributeError", outcomes["unaudited_exec"], "fork_exec raises no audit event, so it is gone: %v", outcomes)
	assert.Equal(t, "ImportError", outcomes["reimported_exec"], "a fresh import would bring fork_exec back: %v", outcomes)
	assert.Regexp(t, `fork_exec|is not available to code blocks on AWS Lambda`, outcomes["spawned_child"], "a spawned interpreter would start without the hook: %v", outcomes)
	assert.Equal(t, "ImportError", outcomes["subinterpreter"], "a sub-interpreter starts without the hook: %v", outcomes)
	const withheld = "is not available to code blocks on AWS Lambda"
	assert.Contains(t, outcomes["recreated_builtin"], withheld, "a fresh built-in module would bring fork_exec back: %v", outcomes)
	assertExtensionRouteRefused(t, outcomes["extension_loader"], withheld)
	assert.Contains(t, outcomes["guard_closure"], withheld, "the guard's own state must not be reachable through a closure: %v", outcomes)
	assert.Contains(t, outcomes["fresh_imp"], withheld, "a fresh _imp would bring the unguarded create back: %v", outcomes)
	assert.Equal(t, "ImportError", outcomes["native"], "ctypes is withheld: %v", outcomes)
	assert.Equal(t, "LookupError: ctypes was never loaded", outcomes["pointer"], "ctypes' types must never be loaded where user code runs: %v", outcomes)
	assert.Equal(t, "reached", outcomes["other_thread"], "a judgement on another thread must not refuse this one: %v", outcomes)
	for _, route := range []string{"guard_defaults", "signal_defaults", "make_from_traceback", "judge_from_traceback", "gc_walk", "trace"} {
		assert.Contains(t, outcomes[route], "PermissionError: "+introspectionRefusal, "route %s: %v", route, outcomes)
	}
	assertGuardStateRefused(t, outcomes["guard_state"])
	assert.Equal(t, "reached", outcomes["connected_sendmsg"], "sendmsg on a connected socket is judged at its connect: %v", outcomes)
	assert.Equal(t, "PermissionError: code blocks on AWS Lambda cannot build code objects", outcomes["code_new"], "%v", outcomes)
	assert.Equal(t, "PermissionError: code blocks on AWS Lambda cannot load code with marshal", outcomes["marshal_loads"], "%v", outcomes)
	assert.Contains(t, outcomes["crafted_pyc"], "load cached bytecode only from the sandbox libraries", "bytecode user code wrote must not load: %v", outcomes)
	assert.Equal(t, "reached", outcomes["library_import"], "a library module still imports: %v", outcomes)
	assert.Equal(t, "from source", outcomes["own_module_cache"], "a cache user code wrote is never loaded: %v", outcomes)
	assert.Equal(t, "reached", outcomes["frozen_import"], "a frozen module still imports: %v", outcomes)
	assert.Equal(t, "ignored", outcomes["frozen_with_data"], "frozen code comes from the interpreter's own table: %v", outcomes)
	assert.Equal(t, "PermissionError: code blocks on AWS Lambda cannot load code with marshal", outcomes["marshal_load_file"], "%v", outcomes)
	assert.Equal(t, "reached", outcomes["asyncio"], "asyncio builds a code object as it loads, and must still import: %v", outcomes)
	assert.Equal(t, "async def kept: True; yield from a native coroutine: TypeError", outcomes["coroutine_kinds"], "types.coroutine without a new code object: %v", outcomes)
	assert.Equal(t, "PermissionError: code blocks on AWS Lambda cannot replace a function's code", outcomes["relay_code"], "a signal relay must keep the code that drops the frame: %v", outcomes)
	assert.Regexp(t, `^ImportError: `, outcomes["guard_frame_walk"], "the module-creation guard must run no user code: %v", outcomes)
	assert.Regexp(t, `^TypeError: .*; PermissionError\(`, outcomes["judge_frame_walk"], "the judge takes no override and no sequence of the caller's: %v", outcomes)
	for _, route := range []string{"unmarshal_by_signal", "unmarshal_by_finaliser"} {
		assert.Regexp(t, `^refused [1-9][0-9]* during a load$`, outcomes[route], "code that runs while a library loads must not unmarshal: route %s: %v", route, outcomes)
	}
	for _, route := range []string{"forked", "forked_child"} {
		assert.Equal(t, "PermissionError", outcomes[route], "a forked child keeps the hook: route %s: %v", route, outcomes)
	}
	// The listener accepts one connection at a time, so once this sentinel is
	// counted every earlier connection is too.
	sentinel, err := net.Dial("tcp", listening)
	require.NoError(t, err)
	peer := sentinel.LocalAddr().String()
	_ = sentinel.Close()
	require.Eventually(t, func() bool { return reachedAPI.saw(peer) }, 5*time.Second, 10*time.Millisecond, "the listener never accepted the sentinel")
	assert.Equal(t, 1, reachedAPI.count(), "nothing user code ran may connect to the runtime API: %v", outcomes)
}
