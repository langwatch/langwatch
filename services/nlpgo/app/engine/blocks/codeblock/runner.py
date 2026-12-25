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
      "env":         {"NAME": "value", ...},
      "confine_process_group": true | false,
      "fence_runtime_api":     "<host:port of the Lambda runtime API>" | "",
      "syscall_filter":        true | false,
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
    # Exec already hid a process started from an execute-only interpreter, and
    # ctypes stays unloaded: its types reach memory with no audit event, through
    # object.__subclasses__(), whatever the hook refuses afterwards.
    if os.geteuid() != 0 and os.stat("/proc/self/environ").st_uid != os.geteuid():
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

# (audit arch, setsid, setpgid, execve, execveat) per machine, for the filters below.
_SYSCALLS = {
    "x86_64": (0xC000003E, 112, 109, 59, 322),
    "aarch64": (0xC00000B7, 157, 154, 221, 281),
}


def _machine_syscalls() -> tuple:
    import platform

    numbers = _SYSCALLS.get(platform.machine())
    if numbers is None:
        raise OSError(0, f"no syscall filter for {platform.machine()}")
    return numbers


def _refuse_syscalls(refused: tuple, exec_from: tuple = ()) -> None:
    """Install a seccomp filter refusing `refused` (EPERM) and every other ABI.

    `exec_from` is (execveat, fd): execveat is then refused except on that
    descriptor with AT_EMPTY_PATH, the one exec the runner itself makes. A
    filter cannot be removed, and it holds for this process and everything it
    starts, so user code that runs after this cannot undo it.
    """
    import ctypes

    arch = _machine_syscalls()[0]
    ld_abs, jeq, jge, ret = 0x20, 0x15, 0x35, 0x06
    allow, refuse = 0x7FFF0000, 0x00050000 | 1  # SECCOMP_RET_ERRNO | EPERM
    rows = [
        (ld_abs, 0, 0, 4),                     # arch
        (jeq, 0, "refuse", arch),              # any other ABI is refused outright
        (ld_abs, 0, 0, 0),                     # syscall number
        (jge, "refuse", 0, 0x40000000),        # x32 numbers -> refuse
    ]
    rows += [(jeq, "refuse", 0, number) for number in refused]
    if exec_from:
        execveat, fd = exec_from
        rows += [
            (jeq, 0, "allow", execveat),
            (ld_abs, 0, 0, 16),                # args[0], low word: the descriptor
            (jeq, 0, "refuse", fd),
            (ld_abs, 0, 0, 48),                # args[4], low word: the flags
            (jeq, "allow", "refuse", 0x1000),  # AT_EMPTY_PATH
        ]
    at = {"allow": len(rows), "refuse": len(rows) + 1}
    program = [(code, at.get(jt, i + 1) - i - 1, at.get(jf, i + 1) - i - 1, k)
               for i, (code, jt, jf, k) in enumerate(rows)]
    program += [(ret, 0, 0, allow), (ret, 0, 0, refuse)]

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


def confine_process_group() -> None:
    """Refuse setsid and setpgid to this process and everything it starts.

    nlpgo asks for this where it cannot adopt orphans (AWS Lambda refuses
    PR_SET_CHILD_SUBREAPER): a process that left the run's process group
    there would outlive the run. With both calls refused the group is the
    whole run, and nlpgo kills the group when the run ends.
    """
    _, setsid, setpgid, _, _ = _machine_syscalls()
    _refuse_syscalls((setsid, setpgid))


def refuse_exec(exec_fd: int) -> None:
    """Refuse execve and execveat to this process and everything it starts,
    except the runner's own exec of the interpreter open at `exec_fd`."""
    _, _, _, execve, execveat = _machine_syscalls()
    _refuse_syscalls((execve,), exec_from=(execveat, exec_fd))


# Names the descriptor a restaged interpreter reads its payload from.
_STAGED_PAYLOAD = "NLPGO_CODE_BLOCK_STAGED_PAYLOAD"


def restage(raw: str, exec_fd: int) -> None:
    """Run this payload in a fresh interpreter, the same process, that never
    loaded ctypes; the filters installed here hold across the exec."""
    staged = os.memfd_create("payload", 0)
    data = memoryview(raw.encode("utf-8"))
    while data:
        data = data[os.write(staged, data):]
    os.lseek(staged, 0, os.SEEK_SET)
    os.set_inheritable(staged, True)
    os.execve(exec_fd, sys.orig_argv, {**os.environ, _STAGED_PAYLOAD: str(staged)})


_RUNTIME_API_REFUSAL = "code blocks cannot reach the Lambda runtime API"
_GUARDS_REFUSAL = "code blocks on AWS Lambda cannot inspect or trace the interpreter's guards"
_WITHHELD = " is not available to code blocks on AWS Lambda"

def fence_runtime_api(address: str) -> None:
    """Keep user code off the Lambda runtime API at `address` ("host:port").

    A second layer, not the boundary: what it refuses, and the ways past it,
    are in specs/nlp-go/_shared/contract.md §7.
    """
    if "_ctypes" in sys.modules:
        raise OSError(0, "ctypes is loaded, and its types write memory past any audit hook")

    import _imp
    import _posixsubprocess
    import _signal
    import functools
    import types
    import _socket
    import _thread
    import posix
    import subprocess

    # No function below closes over a variable or reads a global: each takes
    # what it judges with as defaults, which the hook refuses to show or replace.
    # One that holds power takes them as one positional-only tuple, so a caller
    # can replace all of it or none. `busy` holds a thread's id per judgement,
    # module creation or load in progress on it.
    busy, families = [], (_socket.AF_INET, _socket.AF_INET6)

    def packed(host, *, sub=issubclass, kind=type, string=str, exact=str.__str__, cut=str.partition,
               inet_pton=_socket.inet_pton, families=families, os_error=OSError,
               refusal=PermissionError) -> bytes:
        """The literal address `host` names; a name is refused."""
        if sub(kind(host), string):
            host = cut(exact(host), "%")[0]
            for family in families:
                try:
                    return inet_pton(family, host)
                except os_error:
                    pass
        raise refusal("code blocks connect to a resolved address, as socket.create_connection does")

    api_host, _, api_port = address.rpartition(":")
    api_packed, api_port = packed(api_host.strip("[]")), int(api_port)

    def refused_target(sock, target, *, family_of=_socket.socket.family.__get__, families=families,
                       item=tuple.__getitem__, as_int=int.__int__, packed=packed, size=len,
                       api_port=api_port, api_packed=api_packed,
                       mapped_prefix=b"\0" * 10 + b"\xff\xff") -> bool:
        # sendmsg on a connected socket names no address: its connect was judged.
        if target is None or family_of(sock) not in families:
            return False
        ip, port = packed(item(target, 0)), as_int(item(target, 1))
        if size(ip) == 16 and ip[:12] == mapped_prefix:
            ip = ip[12:]
        if size(ip) == 4:
            if ip[0] == 169 and ip[1] == 254:
                return True
            local = ip[0] == 127 or ip == b"\0\0\0\0"
        else:
            if ip[0] == 0xFE and ip[1] & 0xC0 == 0x80:
                return True
            local = ip[:15] == b"\0" * 15 and ip[15] in (0, 1)
        return port == api_port and (local or ip == api_packed)

    def resolved(path, *, open_fd=posix.open, flags=posix.O_PATH | posix.O_CLOEXEC,
                 read_link=posix.readlink, close_fd=posix.close) -> str:
        """The file `path` names, as the kernel resolves it: C calls only."""
        fd = open_fd(path, flags)
        try:
            return read_link(f"/proc/self/fd/{fd}")
        finally:
            close_fd(fd)

    def ends_in_mem(path, *, sub=issubclass, kind=type, string=str, octets=bytes, last_s=str.rpartition, eq_s=str.__eq__,
                    last_b=bytes.rpartition, eq_b=bytes.__eq__) -> bool:
        """Whether `path` ends in `mem`, as /proc/<pid>/mem does by any spelling.
        Not str or bytes (os and io hand the hook the converted path): refused."""
        if sub(kind(path), string):
            return eq_s(last_s(path, "/")[2], "mem")
        if sub(kind(path), octets):
            return eq_b(last_b(path, b"/")[2], b"mem")
        return True

    def names_memory(path, by_descriptor, *, ends_in_mem=ends_in_mem, sub=issubclass, kind=type, string=str,
                     last_s=str.rpartition, last_b=bytes.rpartition, starts_s=str.startswith, starts_b=bytes.startswith,
                     cat_s=str.__add__, cat_b=bytes.__add__, eq_s=str.__eq__, resolved=resolved, refusal=PermissionError) -> bool:
        """Whether opening `path` opens a process's memory: a file named mem whose
        directory the kernel resolves into /proc. os.open may resolve a relative
        path against a directory descriptor the hook is not shown: refused."""
        if not ends_in_mem(path):
            return False
        if sub(kind(path), string):
            head, sep, absolute = last_s(path, "/")[0], last_s(path, "/")[1], starts_s(path, "/")
            directory = cat_s("/proc/self/cwd/", head) if not absolute else head if head else "/"
            directory = directory if sep or absolute else "/proc/self/cwd"
        else:
            head, sep, absolute = last_b(path, b"/")[0], last_b(path, b"/")[1], starts_b(path, b"/")
            directory = cat_b(b"/proc/self/cwd/", head) if not absolute else head if head else b"/"
            directory = directory if sep or absolute else b"/proc/self/cwd"
        if by_descriptor and not absolute:
            raise refusal("code blocks cannot os.open a relative path named mem, which may be process memory: use open() or an absolute path")
        where = resolved(directory)
        return eq_s(where, "/proc") or starts_s(where, "/proc/")

    def withheld(name, *, exact=str.__str__, last=str.rpartition) -> bool:
        """A module that would restore an unaudited exec, an unguarded module
        creation or a sub-interpreter, which starts without the hook."""
        return last(exact(name), ".")[2] in {"_imp", "_posixsubprocess", "_xxsubinterpreters", "_xxinterpchannels",
                                             "_interpreters", "_interpchannels", "_interpqueues",
                                             "ctypes", "_ctypes", "_testcapi", "_testinternalcapi"}

    # Native code loads only from the read-only library directories this
    # interpreter started with: a library user code wrote runs outside the hook.
    trusted = tuple(
        os.path.realpath(entry) + os.sep
        for entry in sys.path
        if entry and os.path.isdir(entry) and not os.access(entry, os.W_OK)
    )

    # Bytecode user code supplies can corrupt memory past the hook, so code
    # objects are never built, and marshal loads only the exact bytes a loader
    # below expects, once: `loading` holds (thread id, bytes) per expected load.
    loading = []

    def judge(event, args, state=None, /):
        """The refusal for one audit event, or None. Never raises, so no
        traceback carries this frame; takes only an exact str and tuple."""
        (busy, loading, ident, mine, sub, kind, string, integer, octets, same, starts, refused_target, resolved,
         names_memory, ends_in_mem, withheld, trusted, refusal, missing, failure, api_refusal, guards_refusal,
         unavailable, sequence, same_text) = state
        if kind(event) is not string or kind(args) is not sequence:
            return refusal(guards_refusal)
        me = ident()
        busy.append(me)
        try:
            if event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
                if refused_target(args[0], args[1]):
                    return refusal(api_refusal)
            elif event in ("os.exec", "os.posix_spawn", "os.spawn", "os.system", "subprocess.Popen"):
                # A forked child keeps this hook; only an exec'd one would not.
                return refusal("code blocks on AWS Lambda cannot start other programs")
            elif event in ("ctypes.dlopen", "ctypes.call_function", "ctypes.cdata"):
                return refusal("code blocks on AWS Lambda cannot call native code through ctypes")
            elif event == "cpython.PyInterpreterState_New":
                return refusal("code blocks on AWS Lambda cannot start another interpreter")
            elif event == "code.__new__":
                return refusal("code blocks on AWS Lambda cannot build code objects")
            elif event in ("marshal.loads", "marshal.load"):
                for entry in loading:
                    if event == "marshal.loads" and entry[0] == me and sub(kind(args[0]), octets) and same(entry[1], args[0]):
                        loading.remove(entry)
                        return None
                return refusal("code blocks on AWS Lambda cannot load code with marshal")
            elif event == "import":
                name, path = args[0], args[1]
                if sub(kind(name), string) and withheld(name):
                    return missing(f"{name}{unavailable}")
                if sub(kind(path), string) and args[2] is None and not starts(resolved(path), trusted):
                    return missing(f"native module {name} is not from the sandbox libraries")
            elif event == "open":
                # os.open alone passes no mode; it is the one that takes a dir_fd.
                if not sub(kind(args[0]), integer) and names_memory(args[0], args[1] is None):
                    return refusal("code blocks cannot open process memory")
            elif event == "os.symlink":
                if ends_in_mem(args[0]):
                    return refusal("code blocks cannot link to process memory")
            elif event in ("object.__getattr__", "object.__setattr__", "object.__delattr__"):
                # A function's new code could undo what a guard or relay does.
                if event == "object.__setattr__" and sub(kind(args[1]), string) and same_text(args[1], "__code__"):
                    return refusal("code blocks on AWS Lambda cannot replace a function's code")
                for fn in mine:
                    if fn is args[0]:
                        return refusal(guards_refusal)
                if busy.count(me) > 1:
                    return refusal(guards_refusal)
            elif event in ("gc.get_objects", "gc.get_referrers", "gc.get_referents", "sys.settrace",
                           "sys.setprofile", "sys._current_frames", "sys._current_exceptions",
                           "sys.addaudithook", "sys.monitoring.register_callback"):
                return refusal(guards_refusal)
            elif event == "sys._getframe" and busy.count(me) > 1:
                return refusal(guards_refusal)
            return None
        except failure as e:
            e.__context__ = e.__cause__ = None
            return e.with_traceback(None)
        finally:
            busy.remove(me)

    guards = []
    module_spec = sys.modules["_frozen_importlib"].ModuleSpec
    fields_of = module_spec.__dict__["__dict__"].__get__
    for which in ("create_builtin", "create_dynamic"):

        def make(name, origin, state=(getattr(_imp, which), withheld, busy, _thread.get_ident, SimpleNamespace, str,
                                      Exception, _WITHHELD, type), /):
            """The module `name` from exact strings, so no user code runs here, or
            the reason it is refused. Never raises, so no traceback carries `create`."""
            create, withheld, busy, ident, spec, text, failure, unavailable, kind = state
            if kind(name) is not text or not (origin is None or kind(origin) is text):
                return "code blocks on AWS Lambda create modules from a plain spec"
            if withheld(name):
                return f"{name}{unavailable}"
            me = ident()
            busy.append(me)
            try:
                return create(spec(name=name, origin=origin))
            except failure as e:
                return text(e)
            finally:
                busy.remove(me)

        def guard(spec, file=None, state=(make, type, module_spec, fields_of, dict.get, dict, str, ImportError), /):
            """Reads an exact ModuleSpec's own fields, never its attributes, so no
            property or key of the caller's runs here."""
            make, kind, module_spec, fields_of, get, plain, string, missing = state
            fields = fields_of(spec) if kind(spec) is module_spec else None
            if kind(fields) is not plain:
                raise missing("code blocks on AWS Lambda create modules from a plain spec")
            for key in fields:
                if kind(key) is not string:
                    raise missing("code blocks on AWS Lambda create modules from a plain spec")
            created = make(get(fields, "name"), get(fields, "origin"))
            if kind(created) is string:
                raise missing(created)
            return created

        guards += [make, guard]
        # A built-in or extension module can be created without an import event.
        setattr(_imp, which, guard)

    bootstrap = sys.modules["_frozen_importlib_external"]

    def read_whole(fd, *, read=posix.read, join=bytes.join) -> bytes:
        chunks, chunk = [], read(fd, 1 << 20)
        while chunk:
            chunks.append(chunk)
            chunk = read(fd, 1 << 20)
        return join(b"", chunks)

    def read_cached(bytecode_path, name, source_path, state=(bootstrap._compile_bytecode, loading, busy,
                    _thread.get_ident, trusted, str.startswith, posix.open, posix.O_RDONLY | posix.O_CLOEXEC,
                    posix.readlink, posix.close, read_whole, compile, type, str, Exception), /):
        """The import system's cached module, re-read from its file so no caller
        supplies the bytes: from a read-only library directory, else compiled from
        its source; or why not. Never raises, so no traceback carries `loading`."""
        (compile_cached, loading, busy, ident, trusted, starts, open_fd, flags, read_link, close_fd, read_whole,
         compile_source, kind, string, failure) = state
        plain = (name is None or kind(name) is string) and (source_path is None or kind(source_path) is string)
        if kind(bytecode_path) is not string or not plain:
            return "code blocks on AWS Lambda load cached bytecode by a plain path"
        try:
            fd = open_fd(bytecode_path, flags)
            try:
                where = read_link(f"/proc/self/fd/{fd}")
                data = read_whole(fd) if starts(where, trusted) else None
            finally:
                close_fd(fd)
            if data is None:
                if source_path is None:
                    return f"code blocks on AWS Lambda load cached bytecode only from the sandbox libraries, not {where}"
                fd = open_fd(source_path, flags)
                try:
                    source = read_whole(fd)
                finally:
                    close_fd(fd)
                return compile_source(source, source_path, "exec", dont_inherit=True)
        except failure as e:
            return string(e)
        me = ident()
        expected = (me, data[16:])
        loading.append(expected)
        busy.append(me)
        try:
            return compile_cached(expected[1], name=name, bytecode_path=bytecode_path, source_path=source_path)
        except failure as e:
            return string(e)
        finally:
            busy.remove(me)
            if expected in loading:
                loading.remove(expected)

    def load_cached(data, name=None, bytecode_path=None, source_path=None, *, read_cached=read_cached,
                    sub=issubclass, kind=type, string=str, missing=ImportError):
        loaded = read_cached(bytecode_path, name, source_path)
        if sub(kind(loaded), string):
            raise missing(loaded, name=name, path=bytecode_path)
        return loaded

    def thaw(name, state=(_imp.get_frozen_object, _imp.find_frozen, loading, busy, _thread.get_ident, bytes, str,
                          Exception, type), /):
        """A frozen module's code, by name only, so it comes from the interpreter's
        own table; or why not. Never raises, so no traceback carries `loading`."""
        thaw_frozen, find_frozen, loading, busy, ident, octets, text, failure, kind = state
        if kind(name) is not text:
            return "code blocks on AWS Lambda load frozen modules by name"
        me = ident()
        expected = None
        busy.append(me)
        try:
            found = find_frozen(name, withdata=True)
            if found is not None and found[0] is not None:
                expected = (me, octets(found[0]))
                loading.append(expected)
            return thaw_frozen(name)
        except failure as e:
            return text(e)
        finally:
            busy.remove(me)
            if expected is not None and expected in loading:
                loading.remove(expected)

    def load_frozen(name, data=None, state=(thaw, issubclass, type, str, str.__str__, ImportError), /):
        thaw, sub, kind, string, exact, missing = state
        if not sub(kind(name), string):
            raise missing("code blocks on AWS Lambda load frozen modules by name")
        thawed = thaw(exact(name))
        if sub(kind(thawed), string):
            raise missing(thawed, name=name)
        return thawed

    def relay_signals(signalnum, handler, state=None, /):
        """signal.signal, but the handler is handed no frame: the one a signal
        interrupts may be a guard's, whose frame holds what it judges with."""
        install, sub, kind, integer, as_int, call, wrong, unrelayed = state
        if not sub(kind(signalnum), integer):
            raise wrong("signal number must be an integer")
        if sub(kind(handler), integer):
            return unrelayed(install(as_int(signalnum), as_int(handler)))
        if not call(handler):
            raise wrong("signal handler must be signal.SIG_IGN, signal.SIG_DFL, or a callable object")

        def relay(signum, frame, *, handler=handler):
            del frame
            return handler(signum, None)

        return unrelayed(install(as_int(signalnum), relay))

    for relay_code in relay_signals.__code__.co_consts:
        if type(relay_code) is types.CodeType:
            break

    def unrelayed(handler, state=(type, types.FunctionType, relay_code), /):
        """The handler a relay forwards to, so getsignal and signal.signal
        report what the caller installed; any other handler as it is."""
        kind, function, relay_code = state
        if kind(handler) is function and handler.__code__ is relay_code:
            return handler.__kwdefaults__["handler"]
        return handler

    def read_handler(signalnum, state=(_signal.getsignal, unrelayed), /):
        read, unrelayed = state
        return unrelayed(read(signalnum))

    relay_signals.__defaults__ = ((_signal.signal, issubclass, type, int, int.__int__, callable, TypeError, unrelayed),)

    def coroutine(func, *, original=types.coroutine, partial=functools.partial, update=functools.update_wrapper,
                  function=types.FunctionType, kind=type):
        """types.coroutine, which asyncio applies as it loads, without the code
        object it builds for a generator function: that one is wrapped instead,
        so it cannot yield from a native coroutine. Any other is as before."""
        # CO_GENERATOR (0x20) and not CO_COROUTINE | CO_ITERABLE_COROUTINE (0x180).
        if kind(func) is not function or func.__code__.co_flags & 0x1A0 != 0x20:
            return original(func)
        return update(original(partial(func)), func)

    def hook(event, args, judge=judge, /):
        refused = judge(event, args)
        if refused is not None:
            raise refused

    mine = (packed, refused_target, resolved, ends_in_mem, names_memory, withheld, judge, hook, read_whole, read_cached,
            load_cached, thaw, load_frozen, relay_signals, *guards)
    judge.__defaults__ = ((busy, loading, _thread.get_ident, mine, issubclass, type, str, int, bytes, bytes.__eq__,
                           str.startswith, refused_target, resolved, names_memory, ends_in_mem, withheld, trusted,
                           PermissionError, ImportError, BaseException, _RUNTIME_API_REFUSAL, _GUARDS_REFUSAL,
                           _WITHHELD, tuple, str.__eq__),)
    # fork_exec raises no audit event, so it goes, from subprocess's copy too
    # (loaded first, so `import subprocess` still works and Popen is refused).
    del _posixsubprocess.fork_exec, subprocess._fork_exec
    bootstrap._compile_bytecode = load_cached
    _imp.get_frozen_object = load_frozen
    _signal.signal = relay_signals
    _signal.getsignal = read_handler
    types.coroutine = coroutine
    sys.addaudithook(hook)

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


def read_payload() -> tuple:
    """Ask nlpgo for this run's payload, now that this process is hidden, and
    say whether it was staged by this process before a restage.

    Over the socket it named, which it answers by the pid of whoever
    connects: this process gets its own run and nothing else does. Without
    that variable (a developer running the runner by hand, or a platform
    with no such socket) the payload comes on stdin as it used to.
    """
    staged = os.environ.pop(_STAGED_PAYLOAD, None)
    if staged is not None:
        with open(int(staged), "rb") as source:
            return source.read().decode("utf-8"), True
    channel = os.environ.get("NLPGO_CODE_BLOCK_CHANNEL")
    if not channel:
        return sys.stdin.read(), False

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
    return b"".join(chunks).decode("utf-8"), False


def confine_before_user_code(payload: dict, raw: str) -> int:
    """Install the filters this run asked for, and with the Lambda fence move
    on into an interpreter that never loaded ctypes. A non-zero return ends
    the run: one that cannot be held where nlpgo asked does not run at all."""
    fence = bool(payload.get("fence_runtime_api"))
    confine = bool(payload.get("confine_process_group"))
    egress = bool(payload.get("egress_socket"))
    syscall_filter = fence and bool(payload.get("syscall_filter"))
    exec_fd = -1
    try:
        if fence and (confine or egress or syscall_filter):
            exec_fd = os.open(sys.executable, os.O_PATH | os.O_CLOEXEC)
    except OSError as e:
        sys.stderr.write(f"runner: cannot keep this run off the Lambda runtime API: {e}\n")
        return 1
    if confine:
        try:
            confine_process_group()
        except OSError as e:
            sys.stderr.write(f"runner: cannot keep this run in its process group: {e}\n")
            return 1
    if egress:
        try:
            confine_network()
        except OSError as e:
            sys.stderr.write(f"runner: cannot restrict this run's network: {e}\n")
            return 1
    try:
        if syscall_filter:
            refuse_exec(exec_fd)
        if exec_fd >= 0:
            restage(raw, exec_fd)
    except OSError as e:
        sys.stderr.write(f"runner: cannot keep this run off the Lambda runtime API: {e}\n")
        return 1
    return 0


def main() -> int:
    try:
        raw, staged = read_payload()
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
    if not staged:
        refused = confine_before_user_code(payload, raw)
        if refused:
            return refused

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

    # The filter that leaves the egress channel as the only way out is in
    # place (confine_before_user_code); this routes the socket module to it.
    egress = payload.get("egress_socket")
    if egress:
        route_network_through(egress, payload.get("egress_token") or "")

    runtime_api = payload.get("fence_runtime_api")
    if runtime_api:
        try:
            fence_runtime_api(runtime_api)
        except (OSError, ValueError) as e:
            sys.stderr.write(f"runner: cannot keep this run off the Lambda runtime API: {e}\n")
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
