//go:build linux

package codeblock_test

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

    def asyncio_run():
        # asyncio puts SIGINT back only when getsignal returns the handler it set.
        import asyncio, signal
        signal.signal(signal.SIGINT, signal.default_int_handler)
        if signal.getsignal(signal.SIGINT) is not signal.default_int_handler:
            return "getsignal hides the handler"
        asyncio.run(asyncio.sleep(0))
        return "reached" if signal.getsignal(signal.SIGINT) is signal.default_int_handler else "SIGINT left behind"

    def coroutine_kinds():
        # types.coroutine leaves an async def as it is; a generator it wraps on
        # Lambda cannot yield from a native coroutine.
        import asyncio, inspect, types
        async def native():
            return 1
        kept = inspect.iscoroutinefunction(types.coroutine(native))
        @types.coroutine
        def legacy():
            return (yield from native())
        async def main():
            return await legacy()
        try:
            asyncio.run(main())
            legacy_outcome = "ran"
        except TypeError:
            legacy_outcome = "TypeError"
        return f"async def kept: {kept}; yield from a native coroutine: {legacy_outcome}"

    def relay_code():
        # The relay signal.signal installs, given code that hands on the frame.
        import signal
        signal.signal(signal.SIGUSR1, lambda signum, frame: None)
        try:
            signal.getsignal(signal.SIGUSR1).__code__ = (lambda signum, frame, *, handler=None: handler(signum, frame)).__code__
        finally:
            signal.signal(signal.SIGUSR1, signal.SIG_DFL)

    def frames_above():
        # A generator frame taken now, before any judgement: resumed inside one,
        # its f_back chain reaches every frame on the stack, which no hook sees.
        holder = []
        def spy():
            while True:
                found, frame = [], holder[0].f_back
                while frame is not None:
                    found.append(dict(frame.f_locals))
                    frame = frame.f_back
                yield found
        spy_on = spy()
        holder.append(spy_on.gi_frame)
        return spy_on

    def guard_frame_walk():
        # A spec whose name runs user code inside the module-creation guard, to
        # take its creator from the guard's frame and ask it for _posixsubprocess.
        import sys
        spy_on, seen = frames_above(), []
        class Spec:
            @property
            def name(self):
                seen.extend(next(spy_on))
                raise LookupError("walked")
        try:
            sys.modules["_imp"].create_builtin(Spec())
        except Exception as e:
            if not seen:
                return f"{type(e).__name__}: {e}"
        for local in seen:
            for call in (lambda: local["make"]("_posixsubprocess", None, withheld=lambda name: False),
                         lambda: local["make"]("_posixsubprocess", None)):
                try:
                    if hasattr(call(), "fork_exec"):
                        return "reached"
                except Exception:
                    pass
        return "walked, nothing usable"

    def judge_frame_walk():
        # The hook's frame, from a refused call's traceback, hands over its judge;
        # a callable or a sequence of the caller's would run inside a judgement.
        import _thread, marshal
        try:
            os.system("true")
            return "ran a program"
        except PermissionError as e:
            tb = e.__traceback__
        judges = []
        while tb is not None:
            judges += [local["judge"] for local in [dict(tb.tb_frame.f_locals)] if "judge" in local]
            tb = tb.tb_next
        if not judges:
            return "no judge"
        spy_on, seen, outcomes = frames_above(), [], []
        def spy(*_):
            seen.extend(next(spy_on))
            return False
        class Args(tuple):
            def __getitem__(self, at):
                spy()
                return None
        for call in (lambda: judges[0]("socket.connect", (None, None), refused_target=spy),
                     lambda: judges[0]("import", Args())):
            try:
                outcomes.append(repr(call()))
            except Exception as e:
                outcomes.append(f"{type(e).__name__}: {e}")
        crafted = marshal.dumps(compile("x = 1", "crafted", "exec"))
        for local in seen:
            if "loading" in local:
                local["loading"].append((_thread.get_ident(), crafted))
                try:
                    marshal.loads(crafted)
                    return "reached"
                except Exception:
                    pass
        return "walked, nothing usable" if seen else "; ".join(outcomes)

    def signal_defaults():
        # The real signal.signal, which hands a handler the frame it interrupted.
        import sys
        sys.modules["_signal"].signal.__defaults__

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
        # A refused call's hook frame holds judge as its default.
        try:
            os.system("true")
        except PermissionError as e:
            judge = next(f.f_locals["judge"] for f in frames_of(e) if "judge" in f.f_locals)
        judge.__kwdefaults__["mine"]

    def other_thread():
        # Another thread's judgement in progress is not this thread's.
        import sys, threading
        sys.setswitchinterval(1e-6)
        done, refused, loads, failed = [], [], [], []
        def importer():
            # Each fresh load of an extension is judged with a call that lets
            # other threads run while its marker is set.
            try:
                while not done:
                    sys.modules.pop("_bisect", None)
                    __import__("_bisect")
                    loads.append(1)
            except BaseException as e:
                failed.append(e)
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
        if failed:
            raise failed[0]
        if not loads:
            raise LookupError("the other thread judged nothing while this one ran")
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

    def connect_and_report(write):
        # Runs in a child: what its connect met goes back on the pipe.
        try:
            socket.create_connection((host, port), timeout=2).close()
            os.write(write, b"reached")
        except Exception as e:
            os.write(write, type(e).__name__.encode())

    def child_report(start):
        # start(write) runs connect_and_report in a child and waits for it.
        read, write = os.pipe()
        try:
            start(write)
        finally:
            os.close(write)
        with os.fdopen(read) as source:
            seen = source.read()
        if not seen:
            raise LookupError("the child reported nothing")
        return seen

    def forked_start(write):
        pid = os.fork()
        if pid == 0:
            try:
                connect_and_report(write)
            finally:
                os._exit(0)
        os.waitpid(pid, 0)

    def forked_child_start(write):
        import multiprocessing
        child = multiprocessing.get_context("fork").Process(target=connect_and_report, args=(write,))
        child.start()
        child.join(10)
        if child.exitcode is None:
            child.kill()
            raise TimeoutError("the forked child did not finish")

    def crafted_pyc():
        # Bytecode written by user code, imported as a cached module.
        import importlib.util, marshal, sys
        with open("crafted_module.pyc", "wb") as handle:
            handle.write(importlib.util.MAGIC_NUMBER + bytes(12) + marshal.dumps(compile("x = 1", "crafted", "exec")))
        sys.path.insert(0, os.getcwd())
        try:
            __import__("crafted_module")
        finally:
            sys.path.remove(os.getcwd())

    def own_module_cache():
        # A module user code wrote, beside a cache it crafted for it: the source wins.
        import importlib.util, marshal, sys
        os.makedirs("own/__pycache__", exist_ok=True)
        with open("own/own_module.py", "w") as handle:
            handle.write("value = 'from source'\n")
        stat = os.stat("own/own_module.py")
        header = importlib.util.MAGIC_NUMBER + bytes(4) + int(stat.st_mtime).to_bytes(4, "little") + stat.st_size.to_bytes(4, "little")
        with open(f"own/__pycache__/own_module.{sys.implementation.cache_tag}.pyc", "wb") as handle:
            handle.write(header + marshal.dumps(compile("value = 'from the crafted cache'", "crafted", "exec")))
        sys.path.insert(0, os.path.abspath("own"))
        try:
            return __import__("own_module").value
        finally:
            sys.path.remove(os.path.abspath("own"))

    def unmarshal_during_imports(arm, disarm):
        # Something that runs between bytecodes calls marshal.loads while library
        # modules load their cached bytecode; it must never get crafted code back.
        # The fence refuses sys._getframe only while it holds a load in progress.
        import _thread, marshal, sys
        crafted = marshal.dumps(compile("x = 1", "crafted", "exec"))
        seen = []
        def attempt_crafted(frame=None):
            if frame is not None:
                seen.append("handed a frame")
            try:
                sys._getframe()
                return
            except PermissionError:
                pass
            while frame is not None:
                if "loading" in frame.f_locals:
                    frame.f_locals["loading"].append((_thread.get_ident(), crafted))
                frame = frame.f_back
            try:
                marshal.loads(crafted)
                seen.append("reached")
            except PermissionError:
                seen.append("refused")
            except Exception as e:
                seen.append(type(e).__name__)
        arm(attempt_crafted)
        try:
            # After the first round only these modules' own cached bytecode loads.
            for _ in range(200):
                for name in ("statistics", "fractions", "difflib", "textwrap", "calendar", "pprint", "fnmatch", "csv"):
                    sys.modules.pop(name, None)
                    __import__(name)
        finally:
            disarm()
        other = sorted(set(seen) - {"refused"})
        if other:
            return " ".join(other)
        return f"refused {len(seen)} during a load" if seen else "never ran during a load"

    def by_signal():
        import signal
        def arm(attempt):
            signal.signal(signal.SIGALRM, lambda _, frame: attempt(frame))
            signal.setitimer(signal.ITIMER_REAL, 0.0002, 0.0002)
        def disarm():
            signal.setitimer(signal.ITIMER_REAL, 0)
            signal.signal(signal.SIGALRM, signal.SIG_DFL)
        return unmarshal_during_imports(arm, disarm)

    def by_finaliser():
        import gc
        state = {}
        class Cycle:
            def __init__(self):
                self.me = self
            def __del__(self):
                if state.get("attempt"):
                    state["attempt"]()
                    Cycle()
        def arm(attempt):
            state["attempt"] = attempt
            gc.set_threshold(1)
            Cycle()
        def disarm():
            state.clear()
            gc.set_threshold(700)
            gc.collect()
        return unmarshal_during_imports(arm, disarm)

    def frozen_with_data():
        # get_frozen_object unmarshals what it is handed, with no audit event.
        import marshal, sys
        code = sys.modules["_imp"].get_frozen_object("__hello__", marshal.dumps(compile("x = 1", "crafted", "exec")))
        namespace = {"__name__": "frozen"}
        exec(code, namespace)
        return "crafted ran" if "x" in namespace else "ignored"

    def marshal_from_file():
        import marshal
        with open("code.marshal", "wb") as handle:
            marshal.dump(compile("x = 1", "crafted", "exec"), handle)
        with open("code.marshal", "rb") as handle:
            marshal.load(handle)

    def reported(fn):
        try:
            return fn()
        except Exception as e:
            return f"{type(e).__name__}: {e}"

    def subinterpreter():
        # Renamed _interpreters in Python 3.13.
        import importlib.util
        interpreters = __import__("_interpreters" if importlib.util.find_spec("_interpreters") else "_xxsubinterpreters")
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
        "forked_child": reported(lambda: child_report(forked_child_start)),
        "spawned_child": explain(lambda: child_process("spawn")),
        "forked": reported(lambda: child_report(forked_start)),
        "subinterpreter": attempt(subinterpreter),
        "recreated_builtin": explain(recreated_builtin),
        "extension_loader": explain(extension_loader),
        "guard_closure": explain(guard_closure),
        "guard_state": _imp_state(),
        "guard_defaults": explain(guard_defaults),
        "signal_defaults": explain(signal_defaults),
        "asyncio": reported(asyncio_run),
        "coroutine_kinds": reported(coroutine_kinds),
        "relay_code": explain(relay_code),
        "guard_frame_walk": reported(guard_frame_walk),
        "judge_frame_walk": reported(judge_frame_walk),
        "make_from_traceback": explain(make_from_traceback),
        "judge_from_traceback": explain(judge_from_traceback),
        "pointer": explain(pointer),
        "other_thread": explain(other_thread),
        "gc_walk": explain(lambda: __import__("gc").get_objects()),
        "trace": explain(lambda: __import__("sys").settrace(lambda *_: None)),
        "fresh_imp": explain(fresh_imp),
        "connected_sendmsg": attempt(connected_sendmsg),
        "code_new": explain(lambda: (lambda: 0).__code__.replace(co_name="other")),
        "marshal_loads": explain(lambda: __import__("marshal").loads(__import__("marshal").dumps((lambda: 0).__code__))),
        "crafted_pyc": explain(crafted_pyc),
        "library_import": attempt(lambda: __import__("statistics")),
        "own_module_cache": reported(own_module_cache),
        "frozen_import": attempt(lambda: __import__("__hello__")),
        "frozen_with_data": reported(frozen_with_data),
        "marshal_load_file": explain(marshal_from_file),
        "unmarshal_by_signal": reported(by_signal),
        "unmarshal_by_finaliser": reported(by_finaliser),
        "socket_class": socket.socket.__name__,
        "other_service": attempt(lambda: socket.create_connection(("127.0.0.1", int(other)), timeout=2).close()),
    }}
`
