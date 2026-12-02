"""Redact-and-restore around an OpenAI client's chat completions.

Outgoing messages are redacted before they leave, so the model only sees
placeholders. In the answer, tool call arguments and the assistant's content
are restored, so the app's tools run with real values and the user reads
real values. Tool results sent back on the next turn are redacted again with
the same numbering, because the session carries the mapping across calls.
"""

import inspect
from collections.abc import AsyncIterator, Iterator
from typing import Any

from ._restore import StreamRestorer
from ._session import PiiLevel, PiiSession


def _restore_completion(
    completion: Any, session: PiiSession, mapping_id: str | None
) -> Any:
    for choice in getattr(completion, "choices", None) or []:
        message = getattr(choice, "message", None)
        if message is None:
            continue
        if isinstance(getattr(message, "content", None), str):
            raw = message.content
            message.content = session.restore(raw, mapping_id=mapping_id)
            session.remember(message.content, raw)
        for tool_call in getattr(message, "tool_calls", None) or []:
            function = getattr(tool_call, "function", None)
            if function is not None and isinstance(
                getattr(function, "arguments", None), str
            ):
                raw = function.arguments
                function.arguments = session.restore(raw, mapping_id=mapping_id)
                session.remember(function.arguments, raw)
    return completion


class _ChunkRestorer:
    """Restores the deltas of a chat completion stream, chunk by chunk."""

    def __init__(self, session: PiiSession, mapping_id: str | None) -> None:
        self._session = session
        self._mapping_id = mapping_id
        self._content: dict[int, StreamRestorer] = {}
        self._arguments: dict[tuple[int, int], StreamRestorer] = {}

    def _restorer(self, store: dict[Any, StreamRestorer], key: Any, json_mode: bool) -> StreamRestorer:
        if key not in store:
            store[key] = self._session.stream_restorer(
                json_mode=json_mode, mapping_id=self._mapping_id
            )
        return store[key]

    def __call__(self, chunk: Any) -> Any:
        for choice in getattr(chunk, "choices", None) or []:
            index = getattr(choice, "index", 0) or 0
            delta = getattr(choice, "delta", None)
            finished = getattr(choice, "finish_reason", None) is not None
            if delta is None:
                continue
            content = getattr(delta, "content", None)
            if isinstance(content, str) or finished:
                restorer = self._restorer(self._content, index, False)
                text = restorer.push(content or "")
                if finished:
                    text += restorer.flush()
                if isinstance(content, str) or text:
                    delta.content = text
            for tool_call in getattr(delta, "tool_calls", None) or []:
                function = getattr(tool_call, "function", None)
                arguments = getattr(function, "arguments", None) if function else None
                if isinstance(arguments, str):
                    key = (index, getattr(tool_call, "index", 0) or 0)
                    function.arguments = self._restorer(self._arguments, key, True).push(
                        arguments
                    )
            if finished:
                self._flush_arguments(index, delta)
        return chunk

    def _flush_arguments(self, index: int, delta: Any) -> None:
        held = {
            key: restorer.flush()
            for key, restorer in self._arguments.items()
            if key[0] == index
        }
        tool_calls = getattr(delta, "tool_calls", None) or []
        for tool_call in tool_calls:
            key = (index, getattr(tool_call, "index", 0) or 0)
            text = held.pop(key, "")
            function = getattr(tool_call, "function", None)
            if text and function is not None:
                function.arguments = (function.arguments or "") + text


class _RestoringStream:
    """Wraps an OpenAI ``Stream``, restoring each chunk as it is read."""

    def __init__(self, stream: Any, session: PiiSession, mapping_id: str | None) -> None:
        self._stream = stream
        self._restore = _ChunkRestorer(session, mapping_id)

    def __iter__(self) -> Iterator[Any]:
        for chunk in self._stream:
            yield self._restore(chunk)

    def __enter__(self) -> "_RestoringStream":
        return self

    def __exit__(self, *exc: object) -> None:
        close = getattr(self._stream, "close", None)
        if callable(close):
            close()

    def __getattr__(self, name: str) -> Any:
        return getattr(self._stream, name)


class _AsyncRestoringStream:
    def __init__(self, stream: Any, session: PiiSession, mapping_id: str | None) -> None:
        self._stream = stream
        self._restore = _ChunkRestorer(session, mapping_id)

    async def __aiter__(self) -> AsyncIterator[Any]:
        async for chunk in self._stream:
            yield self._restore(chunk)

    async def __aenter__(self) -> "_AsyncRestoringStream":
        return self

    async def __aexit__(self, *exc: object) -> None:
        close = getattr(self._stream, "close", None)
        if callable(close):
            result = close()
            if inspect.isawaitable(result):
                await result

    def __getattr__(self, name: str) -> Any:
        return getattr(self._stream, name)


class _Completions:
    def __init__(self, completions: Any, session: PiiSession) -> None:
        self._completions = completions
        self._session = session
        # The OpenAI SDK wraps ``create`` in a plain function decorator, so the
        # coroutine is found through ``__wrapped__`` or the class name.
        self._is_async = inspect.iscoroutinefunction(
            inspect.unwrap(completions.create)
        ) or type(completions).__name__.startswith("Async")

    def create(self, *args: Any, **kwargs: Any) -> Any:
        if self._is_async:
            return self._acreate(*args, **kwargs)
        if kwargs.get("messages") is not None:
            kwargs["messages"] = self._session.redact_openai_messages(list(kwargs["messages"]))
        mapping_id = self._session.mapping_id
        response = self._completions.create(*args, **kwargs)
        if kwargs.get("stream"):
            return _RestoringStream(response, self._session, mapping_id)
        return _restore_completion(response, self._session, mapping_id)

    async def _acreate(self, *args: Any, **kwargs: Any) -> Any:
        if kwargs.get("messages") is not None:
            kwargs["messages"] = await self._session.aredact_openai_messages(
                list(kwargs["messages"])
            )
        mapping_id = self._session.mapping_id
        response = await self._completions.create(*args, **kwargs)
        if kwargs.get("stream"):
            return _AsyncRestoringStream(response, self._session, mapping_id)
        return _restore_completion(response, self._session, mapping_id)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._completions, name)


class _Chat:
    def __init__(self, chat: Any, session: PiiSession) -> None:
        self._chat = chat
        self.completions = _Completions(chat.completions, session)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._chat, name)


class PiiOpenAI:
    """An OpenAI client whose chat completions redact and restore PII.

    Everything other than ``chat.completions.create`` is the wrapped client's
    own. ``pii_session`` holds the mapping for the whole conversation.
    """

    def __init__(self, client: Any, session: PiiSession) -> None:
        self._client = client
        self.pii_session = session
        self.chat = _Chat(client.chat, session)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._client, name)


def wrap_openai(
    client: Any,
    *,
    session: PiiSession | None = None,
    level: PiiLevel = "strict",
) -> PiiOpenAI:
    """Wrap an ``OpenAI`` or ``AsyncOpenAI`` client so the model never sees PII.

    Use one wrapped client (or one ``session``) per conversation, so the
    numbering stays the same across turns.
    """
    return PiiOpenAI(client, session or PiiSession(level=level))
