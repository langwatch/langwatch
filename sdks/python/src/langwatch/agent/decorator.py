"""`connect_agent`: the decorator that makes a function a simulation target.

The decorated object stays callable with the original signature, so unit
tests and local scenario runs use it as before. It also answers `.call(input)`
and `.role` for the scenario library, and `.answer(kind, call)` for the
connection client. `.scenario.setup` and `.scenario.teardown` declare the
scenario hooks of ADR-180.
"""

from __future__ import annotations

import asyncio
import functools
import inspect
import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, TypeVar, Union

from pydantic import BaseModel

from .client import refresh_registration, register
from .identity import resolve_environment
from .protocol import AgentRegistration, CallFrame, Message
from .schema import (
    TURN_FIELDS,
    AgentReplyInvalid,
    AgentSignature,
    HookNotDeclared,
    ParameterConflict,
    analyze_signature,
    coerce_state,
    input_schema_hash,
    input_schema_problem,
    merge_parameters,
)

DEFAULT_TIMEOUT_SECONDS = 120
MAX_TIMEOUT_SECONDS = 300
DEFAULT_CONCURRENCY = 10

F = TypeVar("F", bound=Callable[..., Any])

logger = logging.getLogger("langwatch.agent")

Output = Union[str, Message, list[Message]]


@dataclass
class AgentCall:
    """One simulation turn, with every field the platform sends."""

    messages: list[Message]
    new_messages: list[Message] = field(default_factory=list)
    thread_id: str = ""
    session: Any = None
    state: dict[str, Any] | None = None
    trace_id: str | None = None
    parameters: dict[str, Any] = field(default_factory=dict)
    call_id: str | None = None
    run: dict[str, Any] = field(default_factory=dict)
    deadline_at: str | int | float | None = None

    def turn_fields(self) -> dict[str, Any]:
        return {
            "messages": self.messages,
            "new_messages": self.new_messages,
            "thread_id": self.thread_id,
            "session": self.session,
            "state": self.state,
            "trace_id": self.trace_id,
        }


@dataclass
class AgentReply:
    """The function's answer, the session it wants back on the next turn, and
    an update to the scenario's state, if any."""

    output: Output
    session: Any = None
    state: dict[str, Any] | None = None


@dataclass(frozen=True)
class ScenarioRun:
    """The scenario run a hook is called for."""

    scenario_run_id: str | None = None
    scenario_name: str | None = None
    batch_run_id: str | None = None
    # The scenario's fixture parameters: one entity dict or a list of them per
    # name, with `{"$ref": ...}` links left for setup to resolve.
    fixtures: Mapping[str, Any] = field(default_factory=dict, hash=False)

    @classmethod
    def from_frame(cls, run: Mapping[str, Any]) -> ScenarioRun:
        fixtures = run.get("fixtures")
        return cls(
            scenario_run_id=run.get("scenarioRunId"),
            scenario_name=run.get("scenarioName"),
            batch_run_id=run.get("batchRunId"),
            fixtures=fixtures if isinstance(fixtures, Mapping) else {},
        )


@dataclass
class CallAnswer:
    """What one call answers: a turn's output, or a hook's state alone."""

    output: Output | None = None
    session: Any = None
    state: dict[str, Any] | None = None


@dataclass
class ScenarioHook:
    """One declared hook and the run parameters its signature reads."""

    func: Callable[..., Any]
    signature: AgentSignature


class ScenarioHooks:
    """`agent.scenario`: the decorators that declare setup and teardown."""

    def __init__(self, agent: ConnectedAgent) -> None:
        self._agent = agent

    def setup(self, func: F) -> F:
        """`setup(run, **params) -> dict`: makes the test data, returns the state."""
        self._agent.attach_hook("setup", func)
        return func

    def teardown(self, func: F) -> F:
        """`teardown(run, state, **params) -> dict | None`: removes the test data."""
        self._agent.attach_hook("teardown", func)
        return func


def coerce_reply(value: Any) -> AgentReply:
    """A string, one message, a list of messages or an AgentReply.

    Raises `AgentReplyInvalid` for a dict that is not a message or a list with
    an item that is not one: those are the shapes the platform would refuse.
    """
    if isinstance(value, AgentReply):
        return AgentReply(
            output=coerce_reply(value.output).output,
            session=value.session,
            state=value.state,
        )
    if value is None:
        return AgentReply(output="")
    if isinstance(value, str):
        return AgentReply(output=value)
    if isinstance(value, BaseModel):
        return coerce_reply(value.model_dump(mode="json", exclude_none=True))
    if isinstance(value, Mapping):
        return AgentReply(output=coerce_message(value))
    if isinstance(value, (list, tuple)):
        return AgentReply(output=[coerce_message(item) for item in value])
    return AgentReply(output=str(value))


def coerce_message(value: Any) -> Message:
    """One message: a mapping with a non-empty string role."""
    if isinstance(value, BaseModel):
        value = value.model_dump(mode="json", exclude_none=True)
    if not isinstance(value, Mapping):
        raise AgentReplyInvalid(
            reason=f"a list with a {type(value).__name__} item, which is not a message"
        )
    role = value.get("role")
    if not isinstance(role, str) or not role:
        keys = ", ".join(sorted(str(key) for key in value)) or "no keys"
        raise AgentReplyInvalid(
            reason=f"a dict with keys {keys}, which is not a message because it has no role"
        )
    return dict(value)


class ConnectedAgent:
    """The decorated function with its registration and its call binding."""

    def __init__(
        self,
        func: Callable[..., Any],
        *,
        name: str,
        environment: str | None = None,
        parameters: Mapping[str, Any] | None = None,
        enabled: bool | None = None,
        instance_label: str | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        concurrency: int | None = None,
        sticky: bool = False,
        api_key: str | None = None,
        endpoint: str | None = None,
        project_id: str | None = None,
        transport: str | None = None,
    ) -> None:
        if inspect.isgeneratorfunction(func) or inspect.isasyncgenfunction(func):
            raise TypeError(
                f"connect_agent: {getattr(func, '__name__', 'function')} is a generator; "
                "streaming is not supported, return the full reply instead"
            )
        if not callable(func):
            raise TypeError("connect_agent: the decorated object must be callable")
        if not name or not name.strip():
            raise ValueError("connect_agent: name is required")

        self.func = func
        self.name = name.strip()
        self.environment = resolve_environment(environment)
        self.enabled = enabled
        self.instance_label = instance_label
        self.timeout = float(min(max(timeout, 1), MAX_TIMEOUT_SECONDS))
        self.concurrency = (
            concurrency
            if concurrency is not None and concurrency > 0
            else DEFAULT_CONCURRENCY
        )
        self.sticky = sticky
        self.api_key = api_key
        self.endpoint = endpoint
        self.project_id = project_id
        self.transport = transport
        self.is_async = inspect.iscoroutinefunction(func)
        self.signature: AgentSignature = analyze_signature(
            func, agent_call_type=AgentCall, parameters=parameters
        )
        self.hooks: dict[str, ScenarioHook] = {}
        self.scenario = ScenarioHooks(self)
        self.refusal: str | None = None
        """Why this agent stays off the platform; the client skips it when set."""
        self.input_schema: dict[str, Any] | None = None
        """The setup inputs register sends (ADR-226); None when register would refuse them."""
        self._read_input_schema()
        # `updated=()` drops the default `__dict__` merge. That merge runs
        # after the assignments above, so a decorated function that already
        # carries `name`, `timeout` or `environment` would replace the values
        # this agent was built with, and it would register under an identity
        # the caller never asked for.
        functools.update_wrapper(self, func, updated=())

    @property
    def key(self) -> str:
        """`name@environment`, the identity the platform upserts by."""
        return f"{self.name}@{self.environment}"

    @property
    def timeout_ms(self) -> int:
        return int(self.timeout * 1000)

    @property
    def role(self) -> Any:
        """The role the scenario executor reads to pick the agent under test.

        `ScenarioExecutor._next_agent_for_role` compares enum members, so
        this returns the member itself; the string value would never match.
        The scenario package is an optional dependency, so it is imported here
        rather than at module load, and its value stands in without it.

        Only an absent package falls back. Python names the top-level package
        when it is the missing one, so any other name, `scenario.types`
        included, means the package is installed and broken, and that is
        raised: standing in for it would leave the executor unable to match
        the role and fail somewhere far from the cause.
        """
        try:
            from scenario.types import AgentRole
        except ModuleNotFoundError as missing:
            if missing.name != "scenario":
                raise
            return "Agent"
        return AgentRole.AGENT

    def attach_hook(self, kind: str, func: Callable[..., Any]) -> None:
        """Declare a scenario hook, refusing the agent when a parameter clashes.

        The refusal is a warning rather than an exception, like every other
        decoration failure, so the application still imports. A hook declared
        after the connection started registers again, and a refused agent
        leaves the platform.
        """
        if not callable(func):
            raise TypeError(f"{self.name}.scenario.{kind}: the hook must be callable")
        self.hooks[kind] = ScenarioHook(
            func=func,
            signature=analyze_signature(
                func, agent_call_type=AgentCall, skip=1 if kind == "setup" else 2
            ),
        )
        self.refusal = None
        try:
            self.run_parameters()
        except ParameterConflict as conflict:
            self.refusal = f"{conflict.code}: {conflict}"
            logger.warning(
                "connect_agent: %s is not registered, %s", self.name, self.refusal
            )
        else:
            self._read_input_schema()
        refresh_registration(self)

    def _read_input_schema(self) -> None:
        """Build the input schema once per change of the parameter set.

        A schema register would refuse is left out with one warning, so the
        agent still registers, with its `parameters` alone, as before.
        """
        try:
            schema: dict[str, Any] | None = self.run_parameters().input_schema()
        except Exception as error:  # noqa: BLE001 - user types may raise anything; never crash the SDK
            schema, problem = None, f"it could not be built ({error})"
        else:
            problem = input_schema_problem(schema)
        self.input_schema = schema if problem is None else None
        if problem is not None:
            logger.warning(
                "connect_agent: %s registers without an input schema, %s",
                self.name,
                problem,
            )

    def run_parameters(self) -> AgentSignature:
        """The one run-parameter set of the agent and its hooks."""
        return AgentSignature(
            parameters=merge_parameters(
                self.signature, *(hook.signature for hook in self.hooks.values())
            )
        )

    def registration(self) -> AgentRegistration:
        frame: AgentRegistration = {
            "name": self.name,
            "environment": self.environment,
            "parameters": self.run_parameters().json_schema(),
            "concurrency": self.concurrency,
            "timeoutMs": self.timeout_ms,
            "sticky": self.sticky,
            "hooks": {
                "setup": "setup" in self.hooks,
                "teardown": "teardown" in self.hooks,
            },
        }
        if self.input_schema is not None:
            frame["inputSchema"] = self.input_schema
            frame["inputSchemaHash"] = input_schema_hash(self.input_schema)
        return frame

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        return self.func(*args, **kwargs)

    @staticmethod
    def call_from_frame(frame: CallFrame) -> AgentCall:
        """The AgentCall for one `call` frame of the platform."""
        traceparent = frame.get("traceparent")
        trace_id: str | None = None
        if isinstance(traceparent, str):
            parts = traceparent.split("-")
            if len(parts) >= 3 and len(parts[1]) == 32:
                trace_id = parts[1]
        return AgentCall(
            messages=list(frame.get("messages") or []),
            new_messages=list(frame.get("newMessages") or []),
            thread_id=str(frame.get("threadId") or ""),
            session=frame.get("session"),
            state=frame.get("state"),
            trace_id=trace_id,
            parameters=dict(frame.get("params") or {}),
            call_id=frame.get("callId"),
            run=dict(frame.get("run") or {}),
            deadline_at=frame.get("deadlineAt"),
        )

    def bind(self, call: AgentCall) -> tuple[list[Any], dict[str, Any]]:
        """Positional and keyword arguments for one call.

        Turn fields go by declared name only, `**kwargs` receives all of them,
        and an `AgentCall` first parameter receives the object. Run parameters
        are validated here, so a bad value never reaches the function.
        """
        parameters = self.signature.resolve_parameters(call.parameters)
        call.parameters = parameters
        args: list[Any] = []
        kwargs: dict[str, Any] = {}
        turn_fields = call.turn_fields()
        if self.signature.call_parameter is not None:
            args.append(call)
        if self.signature.has_kwargs:
            kwargs.update(turn_fields)
        else:
            for name in self.signature.turn_fields:
                kwargs[name] = turn_fields[name]
        kwargs.update(parameters)
        return args, kwargs

    async def invoke(self, call: AgentCall) -> AgentReply:
        """Run the function for one call and coerce what it returns.

        A sync function runs in a worker thread so the connection loop stays
        free; an async function is awaited on the calling loop. The current
        context, and so the adopted trace, travels into the worker thread.
        """
        args, kwargs = self.bind(call)
        return coerce_reply(await _run(self.func, args, kwargs))

    async def answer(self, kind: str, call: AgentCall) -> CallAnswer:
        """Answer one call of the platform: a turn, a setup or a teardown."""
        if kind == "turn":
            reply = await self.invoke(call)
            return CallAnswer(
                output=reply.output,
                session=reply.session,
                state=coerce_state(reply.state),
            )
        if kind not in ("setup", "teardown"):
            raise ValueError(f"unknown call kind {kind!r}")
        hook = self.hooks.get(kind)
        if hook is None:
            raise HookNotDeclared(agent=self.name, kind=kind)
        run = ScenarioRun.from_frame(call.run)
        args: list[Any] = [run] if kind == "setup" else [run, call.state]
        parameters = hook.signature.resolve_parameters(call.parameters)
        returned = await _run(hook.func, args, parameters)
        if kind == "setup" and returned is None:
            # The platform needs a setup's state; a setup that only seeds data sends an empty one.
            returned = {}
        return CallAnswer(state=coerce_state(returned))

    async def call(self, input: Any) -> Output:
        """Duck-typed entry for the scenario library's `AgentAdapter.call`.

        Reads `messages`, `new_messages` and `thread_id` from the input, as
        attributes or as keys, and returns the output alone.
        """

        def read(name: str, default: Any) -> Any:
            if isinstance(input, Mapping):
                return input.get(name, default)
            return getattr(input, name, default)

        messages = list(read("messages", []) or [])
        call = AgentCall(
            messages=messages,
            new_messages=list(read("new_messages", []) or []),
            thread_id=str(read("thread_id", "") or ""),
            session=read("session", None),
            state=read("state", None),
            trace_id=read("trace_id", None),
            parameters=dict(read("parameters", {}) or {}),
        )
        reply = await self.invoke(call)
        return reply.output


async def _run(
    func: Callable[..., Any], args: list[Any], kwargs: dict[str, Any]
) -> Any:
    """Await an async function on the calling loop; run a sync one in a worker
    thread so the connection loop stays free. The current context, and so the
    adopted trace, travels into the worker thread."""
    if inspect.iscoroutinefunction(func):
        return await func(*args, **kwargs)
    result = await asyncio.to_thread(func, *args, **kwargs)
    if inspect.isawaitable(result):
        result = await result
    return result


def connect_agent(
    name: str,
    *,
    environment: str | None = None,
    parameters: Mapping[str, Any] | None = None,
    enabled: bool | None = None,
    instance_label: str | None = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    concurrency: int | None = None,
    sticky: bool = False,
    api_key: str | None = None,
    endpoint: str | None = None,
    project_id: str | None = None,
    transport: str | None = None,
) -> Callable[[F], F]:
    """Connect the function that runs your agent to LangWatch Agent Testing.

    The function receives the turn fields it declares (`messages`,
    `new_messages`, `thread_id`, `session`, `state`, `trace_id`), and every other
    parameter with a default is a run parameter the platform can set. The
    connection starts once per process, lazily, on a daemon thread.

    Args:
        name: The agent name shown on the platform.
        environment: Overrides `LANGWATCH_AGENT_ENVIRONMENT`, `APP_ENV`,
            `ENVIRONMENT` and `NODE_ENV`; defaults to `development`.
        parameters: Replaces the run parameters read from the signature.
        enabled: Whether this process connects. Takes any boolean, so one
            expression can gate the deployments that connect. Without it the
            default is true, except when `CI` is truthy; a value given here
            replaces that rule rather than adding to it, so keep the `CI` half:
            `os.environ.get("APP_ENV") != "production" and not os.environ.get("CI")`.
            `LANGWATCH_AGENT_CONNECT=0` always disables.
        instance_label: Names this process; also `LANGWATCH_AGENT_INSTANCE_LABEL`.
        timeout: Seconds one call may take, default 120, at most 300.
        concurrency: Calls in flight per process, default 10. A test suite sends
            several scenarios at once; the ceiling is there because the model
            providers rate limit the calls behind them.
        sticky: Keep one conversation on one process.
        api_key, endpoint, project_id: Override the SDK configuration.
        transport: `websocket` (default, falls back to HTTP when the upgrade
            is refused) or `http`; also `LANGWATCH_AGENT_TRANSPORT`.
    """

    def decorate(func: F) -> F:
        agent = ConnectedAgent(
            func,
            name=name,
            environment=environment,
            parameters=parameters,
            enabled=enabled,
            instance_label=instance_label,
            timeout=timeout,
            concurrency=concurrency,
            sticky=sticky,
            api_key=api_key,
            endpoint=endpoint,
            project_id=project_id,
            transport=transport,
        )
        register(agent)
        return agent  # type: ignore[return-value]

    return decorate


__all__ = [
    "TURN_FIELDS",
    "AgentCall",
    "AgentReply",
    "CallAnswer",
    "ConnectedAgent",
    "ScenarioRun",
    "coerce_reply",
    "connect_agent",
]
