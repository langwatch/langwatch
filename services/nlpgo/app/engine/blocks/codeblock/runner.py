#!/usr/bin/env python3
"""Code-block sandbox runner.

Invoked by nlpgo for every code-block execution. Asks nlpgo for a JSON
payload describing the user's Python code, declared inputs, declared
outputs and working directory; executes the code in a fresh module
namespace; writes a structured JSON result to the path the payload
names.

Nothing belonging to the run arrives on the command line, in the
variables exec hands this process, or on a descriptor it is handed: all
three are readable from /proc by anything running as the same user,
which every other code block in the container is. This process makes
itself non-dumpable and then asks for the payload, which is why there
is no moment where it holds something and can still be read.

Four accepted user-code shapes (in this order of precedence):

  1. Legacy dspy.Module-style — what 387/388 production code-blocks
     use; kept as the highest-priority shape so existing customer code
     keeps working unchanged after the dspy-rip:

         class Code(dspy.Module):
             def forward(self, **inputs):
                 return {"output": ...}

  2. Class with __call__ — the new idiomatic Python default:

         class Code:
             def __call__(self, **inputs):
                 return {"output": ...}

     We require __call__ to be defined on the class itself
     (`'__call__' in cls.__dict__`) rather than inherited from `type`,
     otherwise every class would false-match (every class has an
     inherited __call__ for instantiation).

  3. Plain class + forward() — transitional shape, kept for back-compat
     with any customer who already wrote `class X: def forward(...)`
     during the dspy-rip transition window:

         class Code:
             def forward(self, **inputs):
                 return {"output": ...}

  4. Top-level execute() — kept for callers (chiefly our own tests +
     trivial sandboxes) that don't want a class:

         def execute(**inputs):
             return {"output": ...}

The user's `import dspy` resolves to the bundled fake_dspy stub (which
provides only Module + Prediction + Signature + InputField +
OutputField + Predict). The real dspy package is NOT in the
subprocess image — see fake_dspy.py for the one-customer-deep
rationale. The stub arrives as source in the payload and is built as a
module in memory: neither it nor this runner is ever written to the
filesystem, so the executed code has no copy of either to rewrite.

Wire shape (the payload, asked for over the socket nlpgo names in
NLPGO_CODE_BLOCK_CHANNEL, or read from stdin where there is none):
    {
      "code":        "<python source>",
      "inputs":      {"name": value, ...},
      "outputs":     ["name", ...],
      "secrets":     {"NAME": "value", ...},
      "params":      {"NAME": value, ...},
      "dspy_stub":   "<python source of the dspy stand-in>",
      "result_path": "<where to write the result>",
      "work_dir":    "<the run's directory, which this process moves into>",
      "nonce":       "<stamped on the result so nlpgo knows it is ours>",
      "env":         {"NAME": "value", ...}
    }

The optional `secrets` map is the project's decrypted secrets (rides on
the workflow DSL as `workflow.secrets`, populated upstream by
addEnvs.ts). When non-empty it is exposed to user code as a `secrets`
namespace object so `secrets.NAME` resolves as attribute access —
matching the Studio code-editor hint and the Python executor's
`build_secrets_preamble`. When absent/empty the name is left undefined,
mirroring the Python preamble's no-op-on-empty behavior.

The optional `params` map is the run's user-defined parameters (rides on
the workflow DSL as `workflow.params`) and is exposed the same way, as a
`params` namespace so `params.NAME` resolves as attribute access. Unlike
secrets, its values keep their JSON types, so a number configured as a
number arrives as an int/float and a boolean arrives as a bool.

Wire shape (result file):
    {
      "outputs":    {"name": value, ...},
      "stdout":     "<captured stdout>",
      "stderr":     "<captured stderr>",
      "duration_ms": <int>,
      "nonce":      "<the nonce from the payload>",
      "error":      null | {
          "type":      "<ExceptionClassName>",
          "message":   "<str(e)>",
          "traceback": "<formatted traceback>"
      }
    }
"""

from __future__ import annotations

import os
import sys

# FIRST, before the payload is asked for: make this process's /proc files
# unreadable to other executions running as the same user. AWS Lambda's
# seccomp refuses the prctl; there the image ships the interpreter
# execute-only, and exec has already done it. Either way the outcome is
# checked, and a process still readable ends the run.
# Rationale: specs/nlp-go/_shared/contract.md §7.
_PR_GET_DUMPABLE = 3
_PR_SET_DUMPABLE = 4
_SUID_DUMP_USER = 1


def _hidden(libc) -> bool:
    dumpable = libc.prctl(_PR_GET_DUMPABLE, 0, 0, 0, 0)
    if dumpable >= 0:
        return dumpable != _SUID_DUMP_USER
    # The kernel hands a non-dumpable process's files to root.
    return os.stat("/proc/self/environ").st_uid != os.geteuid()


def _hide_from_other_executions() -> None:
    if not sys.platform.startswith("linux"):
        return

    import ctypes

    libc = ctypes.CDLL(None, use_errno=True)
    err = 0
    if libc.prctl(_PR_SET_DUMPABLE, 0, 0, 0, 0) != 0:
        err = ctypes.get_errno()
    if not _hidden(libc):
        raise OSError(err, "prctl(PR_SET_DUMPABLE) failed and this process is still readable")


_hide_from_other_executions()

import inspect  # noqa: E402 — everything above runs before the payload exists
import io
import json
import re
import time
import traceback
from contextlib import redirect_stdout, redirect_stderr
from types import ModuleType, SimpleNamespace

# nlpgo passes this runner as source on the command line, so the
# interpreter puts the working directory first on sys.path. Drop it (and
# any relative entry that resolves to it) before anything is imported,
# so no import can be answered by a file the executed code planted: the
# run's directory, which this process moves into once it has its
# payload, is the one place user code can write. PYTHONPATH keeps its
# place: it is how the runtime images reach the curated sandbox
# libraries.
_WORK_DIR = os.getcwd()
sys.path[:] = [
    entry for entry in sys.path
    if entry not in ("", ".", _WORK_DIR) and os.path.abspath(entry) != _WORK_DIR
]

# The `dspy` stand-in arrives in the payload as source, not as a file
# next to the runner, for the same reason the runner itself does. It is
# built as a module in memory and registered before any user code runs.
fake_dspy = None


def install_dspy_stub(source):
    """Build the bundled dspy stand-in from source and register it."""
    global fake_dspy
    module = ModuleType("fake_dspy")
    exec(compile(source, "<fake_dspy>", "exec"), module.__dict__)
    fake_dspy = module
    sys.modules["fake_dspy"] = module
    sys.modules.setdefault("dspy", module)


CODE_BLOCK_USER_AGENT = "langwatch-code-block/1.0"


def name_the_code_block_in_urllib() -> None:
    """Every opener urllib builds sends CODE_BLOCK_USER_AGENT: Cloudflare refuses
    the default "Python-urllib/3.x" with 403 error 1010. build_opener() looks the
    class up when it runs, so urlopen, urlopen(context=...) and the block's own
    openers all get it, and nothing is built here: a proxy set later is still read.
    """
    import urllib.request

    class OpenerDirector(urllib.request.OpenerDirector):
        def __init__(self):
            super().__init__()
            self.addheaders = [("User-agent", CODE_BLOCK_USER_AGENT)]

    urllib.request.OpenerDirector = OpenerDirector


# The runner is compiled from source nlpgo passes on the command line, so its
# frames carry the interpreter's placeholder filename rather than a path. They
# are dropped from what the customer is shown: they say nothing about why the
# customer's code failed, and the frame that named a path used to point at the
# directory the runner ran from.
_RUNNER_FILENAME = (lambda: None).__code__.co_filename
_RUNNER_FRAME = re.compile(
    r'^  File "%s", line \d+.*\n(?:    .*\n)?' % re.escape(_RUNNER_FILENAME),
    re.MULTILINE,
)
_USER_CODE_FILENAME = "<code-block>"


def format_user_traceback() -> str:
    """Format the current exception, without the runner's own frames.

    Formatted as text and filtered, rather than rebuilt from the frame list,
    so a chained exception keeps its "During handling of the above" section.
    A failure the runner raised itself, such as a declared output the code
    never set, has no frame left once its own are gone, and reports as the
    exception alone rather than as a walk through the runner.
    """
    text = _RUNNER_FRAME.sub("", traceback.format_exc())
    if '  File "' in text:
        return text
    return "".join(traceback.format_exception_only(*sys.exc_info()[:2]))


_PAYLOAD_TIMEOUT_S = 30

# (audit arch, setsid, setpgid) per machine, for the filter below.
_GROUP_SYSCALLS = {
    "x86_64": (0xC000003E, 112, 109),
    "aarch64": (0xC00000B7, 157, 154),
}


def confine_process_group() -> None:
    """Refuse setsid and setpgid to this process and everything it starts.

    nlpgo asks for this where it cannot adopt orphans (AWS Lambda refuses
    PR_SET_CHILD_SUBREAPER): a process that left the run's process group
    there would outlive the run. With both calls refused the group is the
    whole run, and nlpgo kills the group when the run ends. A seccomp filter
    cannot be removed, so user code that runs after this cannot undo it.
    """
    import ctypes
    import platform

    numbers = _GROUP_SYSCALLS.get(platform.machine())
    if numbers is None:
        raise OSError(0, f"no process-group filter for {platform.machine()}")
    arch, setsid, setpgid = numbers

    ld_abs, jeq, jge, ret = 0x20, 0x15, 0x35, 0x06
    allow, refuse = 0x7FFF0000, 0x00050000 | 1  # SECCOMP_RET_ERRNO | EPERM
    program = [
        (ld_abs, 0, 0, 4),           # 0 arch
        (jeq, 1, 0, arch),           # 1 native -> 3
        (ret, 0, 0, refuse),         # 2 any other ABI is refused outright
        (ld_abs, 0, 0, 0),           # 3 syscall number
        (jge, 3, 0, 0x40000000),     # 4 x32 numbers -> 8 refuse
        (jeq, 2, 0, setsid),         # 5 -> 8 refuse
        (jeq, 1, 0, setpgid),        # 6 -> 8 refuse
        (ret, 0, 0, allow),          # 7
        (ret, 0, 0, refuse),         # 8
    ]

    class SockFilter(ctypes.Structure):
        _fields_ = [("code", ctypes.c_ushort), ("jt", ctypes.c_ubyte),
                    ("jf", ctypes.c_ubyte), ("k", ctypes.c_uint)]

    class SockFprog(ctypes.Structure):
        _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.POINTER(SockFilter))]

    filters = (SockFilter * len(program))(*[SockFilter(*row) for row in program])
    fprog = SockFprog(len(program), filters)
    libc = ctypes.CDLL(None, use_errno=True)
    pr_set_no_new_privs, pr_set_seccomp, seccomp_mode_filter = 38, 22, 2
    if libc.prctl(pr_set_no_new_privs, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_NO_NEW_PRIVS) failed")
    if libc.prctl(pr_set_seccomp, seccomp_mode_filter, ctypes.byref(fprog), 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_SECCOMP) failed")


_EGRESS_SYSCALLS = {
    # arch, socket, io_uring_setup (enter and register follow it)
    "x86_64": (0xC000003E, 41, 425),
    "aarch64": (0xC00000B7, 198, 425),
}


def confine_network() -> None:
    """Refuse every socket that is not a Unix socket, and io_uring.

    A seccomp filter cannot be removed, so nothing user code runs afterwards
    can open an IP, packet or netlink socket by any API. io_uring is refused
    because it can create and connect sockets without the socket syscall.
    """
    import ctypes
    import platform

    numbers = _EGRESS_SYSCALLS.get(platform.machine())
    if numbers is None:
        raise OSError(0, f"no network filter for {platform.machine()}")
    arch, socket_nr, uring = numbers
    ld, jeq, jge, ret = 0x20, 0x15, 0x35, 0x06
    allow, refuse = 0x7FFF0000, 0x00050000 | 1
    # (label, opcode, k, label if true, label if false); None falls through.
    steps = [
        (None, ld, 4, None, None),
        (None, jeq, arch, "nr", "refuse"),
        ("nr", ld, 0, None, None),
        (None, jge, 0x40000000, "refuse", None),
        (None, jeq, socket_nr, "sock", None),
        (None, jge, uring, "ring", None),
        (None, ret, allow, None, None),
        ("ring", jge, uring + 3, "allow", "refuse"),
        ("sock", ld, 16, None, None),
        (None, jeq, 1, "allow", None),
        (None, jeq, 0, "allow", "refuse"),
        ("allow", ret, allow, None, None),
        ("refuse", ret, refuse, None, None),
    ]
    labels = {step[0]: i for i, step in enumerate(steps) if step[0]}

    class SockFilter(ctypes.Structure):
        _fields_ = [("code", ctypes.c_ushort), ("jt", ctypes.c_ubyte),
                    ("jf", ctypes.c_ubyte), ("k", ctypes.c_uint)]

    class SockFprog(ctypes.Structure):
        _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.POINTER(SockFilter))]

    program = []
    for index, (_, code, k, yes, no) in enumerate(steps):
        jt = labels[yes] - index - 1 if yes else 0
        jf = labels[no] - index - 1 if no else 0
        program.append(SockFilter(code, jt, jf, k))
    filters = (SockFilter * len(program))(*program)
    fprog = SockFprog(len(program), filters)
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(38, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_NO_NEW_PRIVS) failed")
    if libc.prctl(22, 2, ctypes.byref(fprog), 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_SECCOMP) failed")


def route_network_through(channel: str, token: str) -> None:
    """Make the socket module reach out through nlpgo's egress proxy.

    The kernel refuses real IP sockets (see confine_network); this keeps the
    ordinary client libraries working by giving them a stream to the proxy,
    which names the destination and applies the egress policy.
    """
    import errno
    import socket as _socket

    def _text(host):
        return host.decode("ascii") if isinstance(host, (bytes, bytearray)) else host

    real = _socket.socket
    inet = (_socket.AF_INET, _socket.AF_INET6)
    address = "\0" + channel

    class Socket(real):
        def __init__(self, family=-1, type=-1, proto=-1, fileno=None):
            self._via_proxy = fileno is None and family in (-1, 0, *inet)
            if not self._via_proxy:
                super().__init__(family, type, proto, fileno)
                return
            kind = _socket.SOCK_STREAM if type in (-1, 0) else type
            if kind & 0xF != _socket.SOCK_STREAM:
                raise PermissionError(errno.EPERM, "only TCP is available to a code block")
            super().__init__(_socket.AF_UNIX, kind, 0)
            self._wanted = _socket.AF_INET if family in (-1, 0) else family

        @property
        def family(self):
            return self._wanted if getattr(self, "_via_proxy", False) else super().family

        def setsockopt(self, *args):
            try:
                super().setsockopt(*args)
            except OSError:
                if not self._via_proxy:
                    raise

        def connect(self, target):
            if not self._via_proxy:
                return super().connect(target)
            host, port = _text(target[0]), target[1]
            wait = self.gettimeout()
            self.settimeout(wait if wait else 30)
            try:
                super().connect(address)
                name = f"[{host}]" if ":" in str(host) else host
                self.sendall(f"{token} {name}:{port}\n".encode())
                reply = b""
                while not reply.endswith(b"\n"):
                    chunk = self.recv(1)
                    if not chunk:
                        break
                    reply += chunk
            finally:
                self.settimeout(wait)
            if reply.strip() == b"OK":
                return None
            if reply.strip() == b"ERR blocked":
                raise PermissionError(errno.EPERM, f"{host}:{port} is not reachable from a code block")
            if reply.strip() == b"ERR busy":
                raise OSError(errno.EMFILE, "this code block has too many open connections")
            raise ConnectionRefusedError(errno.ECONNREFUSED, f"{host}:{port} is unreachable")

        def connect_ex(self, target):
            try:
                self.connect(target)
            except OSError as e:
                return e.errno or errno.ECONNREFUSED
            return 0

    def getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        # The proxy resolves the name, so the address it checks is the one it dials.
        host = _text(host)
        if port is None:
            number = 0
        else:
            number = int(port) if not isinstance(port, str) or port.isdigit() else _socket.getservbyname(port)
        v6 = host is not None and ":" in host
        return [(_socket.AF_INET6 if v6 else _socket.AF_INET, type or _socket.SOCK_STREAM,
                 6, "", (host, number, 0, 0) if v6 else (host, number))]

    def gethostbyname(host):
        host = _text(host)
        if host.replace(".", "").isdigit():
            return host
        raise _socket.gaierror(_socket.EAI_FAIL, "name lookups are not available in a code block; connect by name instead")

    def gethostbyname_ex(host):
        return (_text(host), [], [gethostbyname(host)])

    _socket.socket = Socket
    _socket.getaddrinfo = getaddrinfo
    _socket.gethostbyname = gethostbyname
    _socket.gethostbyname_ex = gethostbyname_ex


def read_payload() -> str:
    """Ask nlpgo for this run's payload, now that this process is hidden.

    Over the socket it named, which it answers by the pid of whoever
    connects: this process gets its own run and nothing else does. Without
    that variable (a developer running the runner by hand, or a platform
    with no such socket) the payload comes on stdin as it used to.
    """
    channel = os.environ.get("NLPGO_CODE_BLOCK_CHANNEL")
    if not channel:
        return sys.stdin.read()

    import socket

    chunks = []
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(_PAYLOAD_TIMEOUT_S)
        sock.connect("\0" + channel)
        while True:
            chunk = sock.recv(1 << 16)
            if not chunk:
                break
            chunks.append(chunk)
    return b"".join(chunks).decode("utf-8")


def main() -> int:
    try:
        raw = read_payload()
    except OSError as e:
        sys.stderr.write(f"runner: could not read the payload: {e}\n")
        return 1
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as e:
        # No result path to write to: it arrives in the payload that just
        # failed to parse, so this one goes to stderr, which nlpgo reads
        # when no result file turns up.
        sys.stderr.write(f"runner: invalid JSON in the payload: {e}\n")
        return 1

    # The run's own directory, which this process is not started in: a
    # working directory is readable from /proc, and in the moment before
    # the hiding above it would have named the run. Relative paths in user
    # code resolve here, as they always did.
    work_dir = payload.get("work_dir")
    if work_dir:
        os.chdir(work_dir)

    result_path = payload.get("result_path")
    nonce = payload.get("nonce", "")
    if not result_path:
        sys.stderr.write("runner: payload carries no result_path\n")
        return 2

    # The run's own environment: its credential, its scratch directory and
    # the token nlpgo's teardown recognizes its processes by. Set here
    # rather than handed to this process by exec, so none of it sits in
    # the initial environment another execution can read out of /proc.
    for name, value in (payload.get("env") or {}).items():
        os.environ[str(name)] = str(value)

    # Before any user code: a run that cannot be kept in its process group
    # where nlpgo asked for it does not run at all.
    if payload.get("confine_process_group"):
        try:
            confine_process_group()
        except OSError as e:
            sys.stderr.write(f"runner: cannot keep this run in its process group: {e}\n")
            return 1

    # Also before any user code: the egress channel, then the filter that
    # leaves it as the only way out.
    egress = payload.get("egress_socket")
    if egress:
        try:
            route_network_through(egress, payload.get("egress_token") or "")
            confine_network()
        except OSError as e:
            sys.stderr.write(f"runner: cannot restrict this run's network: {e}\n")
            return 1

    stub_source = payload.get("dspy_stub")
    if not stub_source:
        write_result(result_path, nonce, error={
            "type": "ProtocolError",
            "message": "payload carries no dspy_stub source",
            "traceback": "",
        })
        return 1
    install_dspy_stub(stub_source)
    name_the_code_block_in_urllib()

    code = payload.get("code", "")
    inputs = payload.get("inputs", {}) or {}
    declared_outputs = payload.get("outputs", []) or []
    secrets = payload.get("secrets", {}) or {}
    params = payload.get("params", {}) or {}

    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    started = time.perf_counter()
    error = None
    outputs: dict = {}

    try:
        with redirect_stdout(stdout_buf), redirect_stderr(stderr_buf):
            module_globals: dict = {"__name__": "__user_code__"}
            # Expose project secrets as `secrets.NAME` attribute access.
            # Injected as a global (not a source preamble) so user-code
            # line numbers in tracebacks stay accurate. Left undefined
            # when there are no secrets — parity with the Python
            # executor's build_secrets_preamble, which is a no-op on an
            # empty/None map (so `secrets.X` with nothing configured
            # raises NameError on both engines).
            if secrets:
                module_globals["secrets"] = SimpleNamespace(**secrets)
            # Expose the run's parameters as `params.NAME`, injected the
            # same way and left undefined when there are none, so an
            # unconfigured `params.X` raises NameError exactly as an
            # unconfigured `secrets.X` does. Values arrive typed, so a
            # number stays a number and a boolean stays a boolean.
            if params:
                module_globals["params"] = SimpleNamespace(**params)
            exec(compile(code, _USER_CODE_FILENAME, "exec"), module_globals)
            result = _invoke_user_entrypoint(module_globals, inputs)
            result = _coerce_result(result)
            # Validate declared outputs are present (these are wired to
            # downstream nodes; missing them is a contract violation).
            for name in declared_outputs:
                if name not in result:
                    raise KeyError(f"missing_output: {name}")
            # Pass ALL keys through, not just the declared ones. The
            # Studio UI surfaces extra keys ad-hoc — operator-debug
            # returns like `{"output": ..., "dspy": repr(dspy)}` need
            # the diagnostic key visible in the panel even when only
            # "output" is on the node's declared outputs. Filtering
            # would silently drop them.
            outputs = dict(result)
    except Exception as exc:  # noqa: BLE001 — sandbox runner intentionally catches every user-code exception so Go can render a structured error in Studio
        error = {
            "type": type(exc).__name__,
            "message": str(exc),
            "traceback": format_user_traceback(),
        }

    elapsed_ms = int((time.perf_counter() - started) * 1000)
    write_result(
        result_path,
        nonce,
        outputs=outputs,
        stdout=stdout_buf.getvalue(),
        stderr=stderr_buf.getvalue(),
        duration_ms=elapsed_ms,
        error=error,
    )
    return 0 if error is None else 1


def _invoke_user_entrypoint(module_globals: dict, inputs: dict):
    """Find and call the user's entrypoint, supporting all four shapes.

    Resolution order:

      1. A class subclassing fake_dspy.Module (legacy dspy-style code).
      2. A class that defines __call__ on the class itself
         (the new idiomatic default — `instance(**inputs)` invokes it).
      3. A class with a `forward` method (transitional shape from the
         dspy-rip, kept for back-compat with customers who already
         migrated to plain `class X: def forward(...)`).
      4. A top-level `execute(**inputs) -> dict` callable.

    The first match wins. When multiple classes are present at the
    same priority level, the first one declared wins.

    We instantiate classes with no args because every customer code-block
    surveyed defines a no-arg constructor (387 use the implicit
    `dspy.Module.__init__`, 6 define their own `__init__(self)` with no
    args). Customer code that needs constructor args is unsupported by
    design — it didn't appear in production traffic.
    """
    dspy_module_cls = None
    callable_cls = None
    forward_cls = None
    for value in module_globals.values():
        if not inspect.isclass(value):
            continue
        if issubclass(value, fake_dspy.Module) and value is not fake_dspy.Module:
            if dspy_module_cls is None:
                dspy_module_cls = value
            continue
        # __call__ check: must be defined on the class itself, not
        # inherited from `type`. Every class has an inherited __call__
        # for instantiation; without this guard we'd false-match every
        # class the user defines.
        if "__call__" in value.__dict__ and callable(value.__dict__["__call__"]):
            if callable_cls is None:
                callable_cls = value
            continue
        if hasattr(value, "forward") and callable(getattr(value, "forward")):
            if forward_cls is None:
                forward_cls = value

    if dspy_module_cls is not None:
        # dspy.Module.__call__ routes to forward; calling the instance
        # is the path our fake_dspy.Module also follows.
        return dspy_module_cls()(**inputs)
    if callable_cls is not None:
        # Plain Python convention: instances of a class with __call__
        # are themselves callable. `Code()(**inputs)` first instantiates,
        # then __call__ runs.
        return callable_cls()(**inputs)
    if forward_cls is not None:
        return forward_cls().forward(**inputs)

    execute = module_globals.get("execute")
    if execute is not None and callable(execute):
        return execute(**inputs)

    raise NameError(
        "user code must define one of: a class with __call__(self, **inputs), "
        "a class with forward(self, **inputs), a dspy.Module subclass, or a "
        "top-level callable `execute(**inputs) -> dict`"
    )


def _coerce_result(result):
    """Normalize the user-code return value to a plain dict.

    Customer code returns either a dict (most common — survey shows
    386/388) or a `dspy.Prediction(...)` (6 cases — kwargs become
    attributes that we surface as dict keys). None is treated as an
    empty dict so a `forward()` that omits its return doesn't crash
    the runner with a confusing TypeError.
    """
    if result is None:
        return {}
    if isinstance(result, dict):
        return result
    if isinstance(result, fake_dspy.Prediction):
        return dict(result.__dict__)
    raise TypeError(
        f"user-code entrypoint must return dict, dspy.Prediction, or None — got {type(result).__name__}"
    )


def write_result(path, nonce, **fields):
    """Write the result file, stamped with the nonce from the payload.

    nlpgo reads a result only when the stamp matches, so a file written
    by anything that never saw the payload is not read as this run's
    output.
    """
    payload = {
        "outputs": fields.get("outputs", {}),
        "stdout": fields.get("stdout", ""),
        "stderr": fields.get("stderr", ""),
        "duration_ms": fields.get("duration_ms", 0),
        "error": fields.get("error"),
        "nonce": nonce,
    }
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, default=_safe_default)
    except Exception:
        # Last-ditch: dump to stderr so nlpgo at least gets *something*.
        sys.stderr.write(json.dumps(payload, default=_safe_default))


def _safe_default(value):
    """Make non-JSON-serializable values stringifiable rather than crashing."""
    try:
        return str(value)
    except Exception:
        return repr(value)


if __name__ == "__main__":
    sys.exit(main())
