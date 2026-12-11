"""Run code the moment a module is first imported, whoever imports it.

LangEvals patches and configures litellm, but litellm costs about 250 MB at
import, so only an evaluator that calls it should load it. Evaluators, ragas
and dspy import litellm themselves; this hook patches it there, the same way
whichever import comes first.
"""

import importlib.abc
import sys
import threading
from importlib.machinery import ModuleSpec
from types import ModuleType
from typing import Callable, Optional, Sequence

Callback = Callable[[ModuleType], None]

_pending: dict[str, list[Callback]] = {}
_lock = threading.Lock()


def imported(name: str) -> Optional[ModuleType]:
    """The module if it is fully imported, else None (also while it is still loading)."""
    module = sys.modules.get(name)
    spec = getattr(module, "__spec__", None)
    if module is None or getattr(spec, "_initializing", False):
        return None
    return module


def when_imported(name: str, callback: Callback) -> None:
    """Call `callback(module)` once `name` is imported: now, if it already is."""
    with _lock:
        module = imported(name)
        if module is None:
            _pending.setdefault(name, []).append(callback)
            if not any(isinstance(finder, _Finder) for finder in sys.meta_path):
                sys.meta_path.insert(0, _Finder())
            return
    callback(module)


class _Finder(importlib.abc.MetaPathFinder):
    def find_spec(
        self,
        fullname: str,
        path: Optional[Sequence[str]],
        target: Optional[ModuleType] = None,
    ) -> Optional[ModuleSpec]:
        if fullname not in _pending:
            return None
        for finder in sys.meta_path:
            if finder is self or not hasattr(finder, "find_spec"):
                continue
            spec = finder.find_spec(fullname, path, target)
            if spec is not None:
                break
        else:
            return None
        if spec.loader is not None:
            spec.loader = _Loader(spec.loader)
        return spec


class _Loader(importlib.abc.Loader):
    """Runs the real loader, then the module's callbacks; the module keeps the
    real loader, so resource reads (litellm's bundled price list) see no change."""

    def __init__(self, loader: importlib.abc.Loader):
        self._loader = loader

    def create_module(self, spec: ModuleSpec) -> Optional[ModuleType]:
        return self._loader.create_module(spec)

    def exec_module(self, module: ModuleType) -> None:
        module.__loader__ = self._loader
        if module.__spec__ is not None:
            module.__spec__.loader = self._loader
        self._loader.exec_module(module)
        with _lock:
            callbacks = _pending.pop(module.__name__, [])
        for done, callback in enumerate(callbacks):
            try:
                callback(module)
            except BaseException:
                # The failed import is retried later; it must fail the same way, never load unpatched.
                with _lock:
                    _pending.setdefault(module.__name__, [])[:0] = callbacks[done:]
                raise
