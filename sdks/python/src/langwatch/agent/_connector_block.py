"""Typed Scenario Connector blocks: run parameters read from `Code.__call__` (ADR-226).

The platform's code sandbox, which ships this SDK, imports this module. A block's run
parameters are the parameters its `__call__` takes after `self` and `input`: typed by
their annotations, defaulted by their default values, merged across the setup, call
and teardown blocks with the rules an agent and its hooks share.

See modules/agent/specs/scenario-connector-agent.feature
"""

from __future__ import annotations

import inspect
import traceback
from collections.abc import Mapping, Sequence
from typing import Any, Literal, Optional, TypedDict

from pydantic import BaseModel, Field

from .schema import (
    AgentSignature,
    ParameterConflict,
    analyze_signature,
    input_schema_hash,
    input_schema_problem,
    merge_parameters,
)

# The names a block may use with no import (the run-time prelude in scenario-child's
# connector-block.rules.ts is the same list). Globals here, not a source line, so a
# reported line is the user's own.
BLOCK_GLOBALS: dict[str, Any] = {
    "Any": Any,
    "Literal": Literal,
    "Optional": Optional,
    "TypedDict": TypedDict,
    "BaseModel": BaseModel,
    "Field": Field,
}


class _NoAgentCall:
    """A block's first parameter is never an `AgentCall`: `input` is the platform's dict."""


class _Placeholder:
    """Stands in for `secrets` and `params` while deriving: any read answers a placeholder.

    The run sets the real ones, so a block may read them at import; the derive has none.
    """

    def __getattr__(self, name: str) -> Any:
        if name.startswith("__"):
            raise AttributeError(name)
        return self

    def __getitem__(self, key: Any) -> Any:
        return self

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        return self

    def __iter__(self):
        return iter(())

    def __add__(self, other: Any) -> Any:
        return self

    __radd__ = __add__

    def __str__(self) -> str:
        return ""


def block_class(scope: Mapping[str, Any]) -> type | None:
    """The class the code runner calls: the first one that defines `__call__` itself."""
    for name, value in list(scope.items()):
        if BLOCK_GLOBALS.get(name) is value:
            continue
        if inspect.isclass(value) and callable(value.__dict__.get("__call__")):
            return value
    return None


def block_signature(block: type) -> AgentSignature:
    """The run parameters `block.__call__` takes after `self` and `input`."""
    return analyze_signature(block.__call__, agent_call_type=_NoAgentCall, skip=2)


def typed_block(block: type) -> type:
    """`block` behind a class that hands it the run's params, validated, as keywords.

    The params arrive in `input["params"]`. One the run left out takes the code's
    default; one that does not fit its annotation, or a required one the run left
    out, raises `AgentParameterInvalid` naming it before the block runs.
    """
    signature = block_signature(block)

    class TypedBlock:
        def __call__(self, **inputs: Any) -> Any:
            received = inputs.get("input")
            supplied = received.get("params") if isinstance(received, Mapping) else None
            resolved = signature.resolve_parameters(
                supplied if isinstance(supplied, Mapping) else {}
            )
            return block()(**inputs, **resolved)

    TypedBlock.__name__ = block.__name__
    TypedBlock.__qualname__ = block.__qualname__
    return TypedBlock


def derive_connector_schema(blocks: Sequence[Mapping[str, str]]) -> dict[str, Any]:
    """Each block's run parameters and their merged input schema, calling no block.

    `blocks` is `[{"kind": "setup", "code": "..."}, ...]` in the order the run calls
    them. Each block's code is imported, so its top-level statements run, but its
    `__call__` never does. Answers `blocks` (each readable block's input schema) and
    one of: `errors` (a block that does not import, naming its line), `conflict` (one
    name declared unalike, naming the blocks), or the merged `inputSchema` with its
    `inputSchemaHash` and `usedBy`, each name's blocks in declaration order.
    """
    signatures: dict[str, AgentSignature] = {}
    per_block: dict[str, Any] = {}
    errors: list[dict[str, Any]] = []
    for block in blocks:
        kind, code = block["kind"], block["code"]
        read = _read_block(kind=kind, code=code)
        if isinstance(read, dict):
            errors.append(read)
            continue
        signatures[kind], per_block[kind] = read
    if errors:
        return {"blocks": per_block, "errors": errors}

    merged: dict[str, Any] = {}
    used_by: dict[str, list[str]] = {}
    for kind, signature in signatures.items():
        try:
            merged = merge_parameters(AgentSignature(parameters=merged), signature)
        except ParameterConflict as conflict:
            return {
                "blocks": per_block,
                "conflict": {
                    "parameter": conflict.parameter,
                    "blocks": [*used_by.get(conflict.parameter, []), kind],
                    "reason": conflict.reason,
                },
            }
        for name in signature.parameters:
            used_by.setdefault(name, []).append(kind)

    schema = AgentSignature(parameters=merged).input_schema()
    problem = input_schema_problem(schema)
    if problem is not None:
        return {
            "blocks": per_block,
            "errors": [{"message": f"The merged input schema is refused: {problem}"}],
        }
    return {
        "blocks": per_block,
        "inputSchema": schema,
        "inputSchemaHash": input_schema_hash(schema),
        # A list, not a map: the code runner's answer does not keep a map's key order.
        "usedBy": [{"name": name, "blocks": kinds} for name, kinds in used_by.items()],
    }


def _read_block(
    *, kind: str, code: str
) -> tuple[AgentSignature, dict[str, Any]] | dict[str, Any]:
    """The block's signature and input schema, or why not, with its line where known."""
    filename = f"<{kind} block>"
    scope: dict[str, Any] = {
        "__name__": f"connector_{kind}",
        **BLOCK_GLOBALS,
        "secrets": _Placeholder(),
        "params": _Placeholder(),
    }
    try:
        exec(compile(code, filename, "exec", dont_inherit=True), scope)  # noqa: S102 — the sandbox imports the user's own block
    except SyntaxError as error:
        return _block_error(
            kind=kind, line=error.lineno, message=f"SyntaxError: {error.msg}"
        )
    except (Exception, SystemExit) as error:  # noqa: BLE001 — any import failure is reported, not raised
        return _block_error(
            kind=kind,
            line=_line_in(error=error, filename=filename),
            message=f"{type(error).__name__}: {error}",
        )
    block = block_class(scope)
    if block is None:
        # An `execute` function or a `forward` class still runs; it takes no run parameters.
        return AgentSignature(), AgentSignature().input_schema()
    try:
        signature = block_signature(block)
        return signature, signature.input_schema()
    except Exception as error:  # noqa: BLE001 — an unreadable signature is reported, not raised
        return _block_error(
            kind=kind, line=None, message=f"{type(error).__name__}: {error}"
        )


def _block_error(*, kind: str, line: int | None, message: str) -> dict[str, Any]:
    return {"block": kind, "message": message, **({"line": line} if line else {})}


def _line_in(*, error: BaseException, filename: str) -> int | None:
    """The deepest line of the block's own code the error passed through."""
    lines = [
        frame.lineno
        for frame in traceback.extract_tb(error.__traceback__)
        if frame.filename == filename
    ]
    return lines[-1] if lines else None
