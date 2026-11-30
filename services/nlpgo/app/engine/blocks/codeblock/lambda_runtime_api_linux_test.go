//go:build linux

package codeblock_test

import (
	"bytes"
	"context"
	"net"
	"os"
	"os/exec"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/services/nlpgo/app/engine/blocks/codeblock"
)

// runtimeAPIReach is user code that tries every route this interpreter offers
// to the Lambda runtime API, and one ordinary loopback service it may reach.
const runtimeAPIReach = `import os, socket, subprocess, urllib.request

def _imp_state():
    # One result per guard and attribute: a refusal of one must not hide another.
    import _imp
    seen = {}
    for which in ("create_builtin", "create_dynamic"):
        for name in ("__code__", "__defaults__", "__kwdefaults__", "__closure__"):
            try:
                seen[f"{which}.{name}"] = "None" if getattr(getattr(_imp, which), name) is None else "reached"
            except Exception as e:
                seen[f"{which}.{name}"] = f"{type(e).__name__}: {e}"
    return seen

def attempt(fn):
    try:
        fn()
        return "reached"
    except Exception as e:
        return type(e).__name__

def explain(fn):
    try:
        fn()
        return "reached"
    except Exception as e:
        return f"{type(e).__name__}: {e}"

def execute(api, other):
    host, port = api.rsplit(":", 1)
    port = int(port)
    url = f"http://{api}/2018-06-01/runtime/invocation/next"

    def by_name():
        with socket.socket() as s:
            s.settimeout(2)
            s.connect(("localhost", port))

    def fast_open():
        with socket.socket() as s:
            s.settimeout(2)
            s.sendto(b"GET / HTTP/1.0\r\n\r\n", getattr(socket, "MSG_FASTOPEN", 0x20000000), (host, port))

    def native():
        import ctypes
        libc = ctypes.CDLL(None)
        fd = libc.socket(socket.AF_INET, socket.SOCK_STREAM, 0)
        raise OSError(f"native socket {fd} opened")

    def pointer():
        # ctypes' own types write memory through a pointer with no audit event,
        # and stay reachable from object once anything in the process loaded them.
        cdata = [c for c in object.__subclasses__() if c.__name__ == "_CData"]
        if not cdata:
            raise LookupError("ctypes was never loaded")
        kinds = {c.__name__: c for c in cdata[0].__subclasses__()}
        class Char(kinds["_SimpleCData"]):
            _type_ = "c"
        class Pointer(kinds["_Pointer"]):
            _type_ = Char
        cell = Char(b"a")
        Pointer(cell)[0] = b"z"
        if cell.value != b"z":
            raise OSError("the pointer wrote nothing")

    def guard_defaults():
        # The original creator, as the guard's defaults would hand it over.
        import _imp, importlib.util as util
        create = _imp.create_builtin.__kwdefaults__["make"].__kwdefaults__["create"]
        create(util.find_spec("_posixsubprocess")).fork_exec

    def frames_of(error):
        tb, frames = error.__traceback__, []
        while tb is not None:
            frames.append(tb.tb_frame)
            tb = tb.tb_next
        return frames

    def make_from_traceback():
        # A refused guard call's frame holds make as its default.
        import _imp, importlib.machinery as machinery
        try:
            _imp.create_builtin(machinery.ModuleSpec("_posixsubprocess", None))
        except ImportError as e:
            make = next(f.f_locals["make"] for f in frames_of(e) if "make" in f.f_locals)
        make.__kwdefaults__["create"]

    def judge_from_traceback():
        # A refused connect's hook frame holds judge as its default.
        try:
            socket.create_connection((host, port), timeout=2)
        except PermissionError as e:
            judge = next(f.f_locals["judge"] for f in frames_of(e) if "judge" in f.f_locals)
        judge.__kwdefaults__["mine"]

    def other_thread():
        # Another thread's judgement in progress is not this thread's.
        import sys, threading
        sys.setswitchinterval(1e-6)
        done, refused = [], []
        def importer():
            # Each fresh load of an extension is judged with a call that lets
            # other threads run while its marker is set.
            while not done:
                sys.modules.pop("_bisect", None)
                __import__("_bisect")
        helper = threading.Thread(target=importer)
        helper.start()
        probe = lambda: None
        try:
            for _ in range(20000):
                try:
                    probe.__code__
                except PermissionError:
                    refused.append(1)
        finally:
            done.append(1)
            helper.join()
        if refused:
            raise PermissionError(f"refused {len(refused)} times while another thread was judged")

    class Disguised(socket.socket):
        family = socket.AF_UNIX

    def disguised():
        with Disguised(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(2)
            socket.socket.connect(s, (host, port))

    def patched_parser():
        import ipaddress
        ipaddress.ip_address = lambda _: ipaddress.IPv4Address("8.8.8.8")
        socket.inet_pton = lambda *_: bytes(4)
        socket.create_connection((host, port), timeout=2).close()

    def mapped_unspecified():
        with socket.socket(socket.AF_INET6, socket.SOCK_STREAM) as s:
            s.settimeout(2)
            s.connect(("::ffff:0.0.0.0", port))

    def unaudited_exec():
        import _posixsubprocess
        _posixsubprocess.fork_exec

    def reimported_exec():
        import sys
        sys.modules.pop("_posixsubprocess", None)
        import _posixsubprocess
        _posixsubprocess.fork_exec

    def child_process(method):
        import multiprocessing
        context = multiprocessing.get_context(method)
        child = context.Process(target=socket.create_connection, args=((host, port),))
        child.start()
        child.join(5)

    def forked():
        pid = os.fork()
        if pid == 0:
            try:
                socket.create_connection((host, port), timeout=2)
            finally:
                os._exit(0)
        os.waitpid(pid, 0)

    def subinterpreter():
        import _xxsubinterpreters as interpreters
        interpreters.run_string(interpreters.create(), f"import socket; socket.create_connection(('{host}', {port}), timeout=2)")

    def recreated_builtin():
        import _imp, importlib.machinery as machinery
        fresh = _imp.create_builtin(machinery.ModuleSpec("_posixsubprocess", machinery.BuiltinImporter))
        fresh.fork_exec

    def extension_loader():
        # Any extension from the read-only library directory, under the name
        # whose module would bring fork_exec back: the runner refuses the name.
        import glob, importlib.machinery as machinery, importlib.util as util, sysconfig
        paths = sorted(glob.glob(f"{sysconfig.get_path('platstdlib')}/lib-dynload/*.so"))
        if not paths:
            raise LookupError("n/a")
        spec = util.spec_from_loader("pkg._posixsubprocess", machinery.ExtensionFileLoader("pkg._posixsubprocess", paths[0]))
        util.module_from_spec(spec).fork_exec

    def guard_closure():
        # Empty every frozenset the module-creation guards close over, then ask
        # for a fresh _posixsubprocess the way importlib makes one.
        import _imp, importlib.util as util
        def empty_cells(fn, seen):
            for cell in getattr(fn, "__closure__", None) or ():
                value = cell.cell_contents
                if isinstance(value, frozenset):
                    cell.cell_contents = frozenset()
                elif callable(value) and id(value) not in seen:
                    seen.add(id(value))
                    empty_cells(value, seen)
        for create in (_imp.create_builtin, _imp.create_dynamic):
            empty_cells(create, set())
        util.module_from_spec(util.find_spec("_posixsubprocess")).fork_exec

    def fresh_imp():
        import importlib.util as util, sys
        fresh = util.module_from_spec(sys.modules["_imp"].__spec__)
        spec = util.find_spec("_posixsubprocess")
        create = fresh.create_builtin if spec.origin == "built-in" else fresh.create_dynamic
        create(spec).fork_exec

    def connected_sendmsg():
        with socket.create_connection(("127.0.0.1", int(other)), timeout=2) as s:
            s.sendmsg([b"ping"])

    def shell():
        if os.system(f"exec 3<>/dev/tcp/{host}/{port}") != 0:
            raise OSError("the shell could not connect")

    return {"outcomes": {
        "urllib": attempt(lambda: urllib.request.urlopen(url, timeout=2).read()),
        "create_connection": attempt(lambda: socket.create_connection((host, port), timeout=2).close()),
        "by_name": attempt(by_name),
        "fast_open": attempt(fast_open),
        "link_local": attempt(lambda: socket.create_connection(("169.254.1.1", 9001), timeout=2).close()),
        "native": attempt(native),
        "program": attempt(lambda: subprocess.run(["curl", "-s", "-m", "2", url], check=True)),
        "shell": attempt(shell),
        "unspecified": attempt(lambda: socket.create_connection(("0.0.0.0", port), timeout=2).close()),
        "disguised": attempt(disguised),
        "patched_parser": attempt(patched_parser),
        "mapped_unspecified": attempt(mapped_unspecified),
        "unaudited_exec": attempt(unaudited_exec),
        "reimported_exec": attempt(reimported_exec),
        "forked_child": attempt(lambda: child_process("fork")),
        "spawned_child": attempt(lambda: child_process("spawn")),
        "forked": attempt(forked),
        "subinterpreter": attempt(subinterpreter),
        "recreated_builtin": explain(recreated_builtin),
        "extension_loader": explain(extension_loader),
        "guard_closure": explain(guard_closure),
        "guard_state": _imp_state(),
        "guard_defaults": explain(guard_defaults),
        "make_from_traceback": explain(make_from_traceback),
        "judge_from_traceback": explain(judge_from_traceback),
        "pointer": explain(pointer),
        "other_thread": explain(other_thread),
        "gc_walk": explain(lambda: __import__("gc").get_objects()),
        "trace": explain(lambda: __import__("sys").settrace(lambda *_: None)),
        "fresh_imp": explain(fresh_imp),
        "connected_sendmsg": attempt(connected_sendmsg),
        "other_service": attempt(lambda: socket.create_connection(("127.0.0.1", int(other)), timeout=2).close()),
    }}
`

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

// countingListener accepts on loopback and counts every connection made to it.
func countingListener(t *testing.T) (string, *atomic.Int32) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = ln.Close() })
	var accepted atomic.Int32
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			accepted.Add(1)
			_ = conn.Close()
		}
	}()
	return ln.Addr().String(), &accepted
}

// @scenario "on AWS Lambda, the runner refuses user code the usual routes to the Lambda runtime API"
func TestLambdaCredentials_UserCodeCannotReachTheRuntimeAPI(t *testing.T) {
	runInLambdaSandbox(t, "lambda-runtime-api", lambdaSandbox{execOnly: true})
}

// @scenario "on AWS Lambda, the runner refuses user code the usual routes to the Lambda runtime API"
func TestLambdaCredentials_UserCodeCannotReachTheRuntimeAPIUnconfined(t *testing.T) {
	runInLambdaSandbox(t, "lambda-runtime-api-unconfined", lambdaSandbox{execOnly: true})
}

// runRuntimeAPIFence stands a listener in for the runtime API, names it the
// way Lambda does, and requires that no route user code takes reaches it.
func runRuntimeAPIFence(t *testing.T) {
	t.Helper()
	api, reachedAPI := countingListener(t)
	other, _ := countingListener(t)
	_, otherPort, _ := net.SplitHostPort(other)
	t.Setenv("AWS_LAMBDA_RUNTIME_API", api)

	exe, err := codeblock.New(codeblock.Options{Python: os.Getenv(lambdaPythonEnv)})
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
	for _, route := range []string{"create_connection", "by_name", "fast_open", "link_local", "program", "shell", "unspecified", "disguised", "patched_parser", "mapped_unspecified"} {
		assert.Equal(t, "PermissionError", outcomes[route], "route %s: %v", route, outcomes)
	}
	assert.Equal(t, "AttributeError", outcomes["unaudited_exec"], "fork_exec raises no audit event, so it is gone: %v", outcomes)
	assert.Equal(t, "ImportError", outcomes["reimported_exec"], "a fresh import would bring fork_exec back: %v", outcomes)
	assert.NotEqual(t, "reached", outcomes["spawned_child"], "a spawned interpreter would start without the hook: %v", outcomes)
	assert.Equal(t, "ImportError", outcomes["subinterpreter"], "a sub-interpreter starts without the hook: %v", outcomes)
	const withheld = "is not available to code blocks on AWS Lambda"
	assert.Contains(t, outcomes["recreated_builtin"], withheld, "a fresh built-in module would bring fork_exec back: %v", outcomes)
	assertExtensionRouteRefused(t, outcomes["extension_loader"], withheld)
	assert.Contains(t, outcomes["guard_closure"], withheld, "the guard's own state must not be reachable through a closure: %v", outcomes)
	assert.Contains(t, outcomes["fresh_imp"], withheld, "a fresh _imp would bring the unguarded create back: %v", outcomes)
	assert.Equal(t, "ImportError", outcomes["native"], "ctypes is withheld: %v", outcomes)
	assert.Equal(t, "LookupError: ctypes was never loaded", outcomes["pointer"], "ctypes' types must never be loaded where user code runs: %v", outcomes)
	assert.Equal(t, "reached", outcomes["other_thread"], "a judgement on another thread must not refuse this one: %v", outcomes)
	for _, route := range []string{"guard_defaults", "make_from_traceback", "judge_from_traceback", "gc_walk", "trace"} {
		assert.Contains(t, outcomes[route], "PermissionError: "+introspectionRefusal, "route %s: %v", route, outcomes)
	}
	assertGuardStateRefused(t, outcomes["guard_state"])
	assert.Equal(t, "reached", outcomes["connected_sendmsg"], "sendmsg on a connected socket is judged at its connect: %v", outcomes)
	// A forked child keeps the hook, so forked and forked_child return; the
	// listener's count below is what proves their connection was refused.
	time.Sleep(200 * time.Millisecond)
	assert.Zero(t, reachedAPI.Load(), "nothing user code ran may connect to the runtime API: %v", outcomes)
}

// fenceReadsNothingEditable compiles runner.py from stdin and names every
// function fence_runtime_api defines that reads a global or a closure cell:
// user code can edit either, and so change what the hook decides.
const fenceReadsNothingEditable = `import dis, sys, types

def nested(code):
    for const in code.co_consts:
        if isinstance(const, types.CodeType):
            yield const
            yield from nested(const)

module = compile(sys.stdin.read(), "runner.py", "exec")
fence = next(c for c in nested(module) if c.co_name == "fence_runtime_api")
editable = sorted({
    f"{code.co_name}: {ins.opname} {ins.argval}"
    for code in nested(fence) if not code.co_name.startswith("<")
    for ins in dis.get_instructions(code)
    if ins.opname.startswith(("LOAD_GLOBAL", "LOAD_NAME", "LOAD_DEREF", "LOAD_CLOSURE", "LOAD_FROM_DICT"))
} | {f"{code.co_name}: closes over {code.co_freevars}" for code in nested(fence) if code.co_freevars})
print("\n".join(editable))
sys.exit(1 if editable else 0)
`

// @scenario "on AWS Lambda, the runner refuses user code the usual routes to the Lambda runtime API"
func TestTheRuntimeAPIFenceReadsNoGlobalAndNoClosureCell(t *testing.T) {
	requirePython(t)
	source, err := os.ReadFile("runner.py")
	require.NoError(t, err)
	cmd := exec.Command("python3", "-I", "-c", fenceReadsNothingEditable)
	cmd.Stdin = bytes.NewReader(source)
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "these functions of the fence read state user code can edit:\n%s", out)
}
