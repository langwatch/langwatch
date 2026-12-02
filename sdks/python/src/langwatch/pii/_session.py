"""The PII session: one conversation's mapping from placeholders to values.

Every redact call sends the mapping so far, so a value seen on an earlier turn
keeps its placeholder, and merges the platform's answer back in. Restoring
reads the same mapping.
"""

import copy
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

import httpx

from langwatch.api_errors import error_for_status
from langwatch.utils.exceptions import extract_api_error_code, extract_api_error_reasons

from ._restore import StreamRestorer, restore

PiiLevel = Literal["essential", "strict"]

REDACT_PATH = "/api/v1/pii/redact"

# The endpoint takes at most 1000 texts and 100,000 characters per call.
_MAX_ITEMS = 1000
_MAX_CHARACTERS = 90_000


@dataclass
class PiiEntity:
    placeholder: str
    type: str
    index: int | None = None
    start: int | None = None
    end: int | None = None
    path: str | None = None
    """For messages: ``content``, ``content.<j>.text`` or ``tool_calls.<k>.function.arguments``."""


@dataclass
class RedactResult:
    """What one redact call answered.

    ``mapping`` is the full mapping, including what was passed in.
    """

    texts: list[str] | None = None
    messages: list[dict[str, Any]] | None = None
    mapping: dict[str, str] = field(default_factory=dict)
    entities: list[PiiEntity] = field(default_factory=list)
    mapping_id: str | None = None
    """The conversation's mapping id: the one sent, or a new one."""


def _http_client() -> Any:
    from langwatch.state import get_instance
    from langwatch.utils.initialization import ensure_setup

    ensure_setup()
    instance = get_instance()
    if instance is None:
        raise RuntimeError(
            "LangWatch client has not been initialized. Call langwatch.setup() first."
        )
    return instance.rest_api_client


def _raise_for_status(response: httpx.Response) -> None:
    """Raise for a refused call with the status, code and named fields only.

    The request is text that may hold personal data, so nothing from it ever
    reaches the exception message.
    """
    if response.is_success:
        return
    try:
        body: Any = response.json()
    except Exception:
        body = None
    code = extract_api_error_code(body)
    reasons = extract_api_error_reasons(body)
    detail = ""
    if code:
        detail = f" ({code}{': ' + '; '.join(reasons) if reasons else ''})"
    raise error_for_status(
        f"PII redaction failed with status {response.status_code}{detail}",
        status=response.status_code,
        operation="redact",
        code=code,
        body=body,
    )


def _parse(body: Mapping[str, Any]) -> RedactResult:
    return RedactResult(
        texts=body.get("texts"),
        messages=body.get("messages"),
        mapping=dict(body.get("mapping") or {}),
        mapping_id=body.get("mappingId"),
        entities=[
            PiiEntity(
                placeholder=entity.get("placeholder", ""),
                type=entity.get("type", ""),
                index=entity.get("index"),
                start=entity.get("start"),
                end=entity.get("end"),
                path=entity.get("path"),
            )
            for entity in body.get("entities") or []
            if isinstance(entity, Mapping)
        ],
    )


Slot = tuple[str, Callable[[str], None]]


def _message_to_dict(message: Any) -> dict[str, Any]:
    if isinstance(message, Mapping):
        return copy.deepcopy(dict(message))
    dump = getattr(message, "model_dump", None)
    if callable(dump):
        return dump(exclude_none=True)
    raise TypeError(f"Unsupported message type: {type(message).__name__}")


def _openai_message_slots(messages: list[dict[str, Any]]) -> list[Slot]:
    """The text fields of OpenAI chat messages that may carry personal data."""
    slots: list[Slot] = []

    def setter(container: Any, key: Any) -> Callable[[str], None]:
        def set_value(value: str) -> None:
            container[key] = value

        return set_value

    for message in messages:
        content = message.get("content")
        if isinstance(content, str) and content:
            slots.append((content, setter(message, "content")))
        elif isinstance(content, list):
            for part in content:
                if (
                    isinstance(part, dict)
                    and part.get("type") == "text"
                    and isinstance(part.get("text"), str)
                    and part["text"]
                ):
                    slots.append((part["text"], setter(part, "text")))
        for tool_call in message.get("tool_calls") or []:
            function = tool_call.get("function") if isinstance(tool_call, dict) else None
            if isinstance(function, dict) and isinstance(function.get("arguments"), str):
                slots.append((function["arguments"], setter(function, "arguments")))
    return slots


class PiiMappingMismatchError(ValueError):
    """The platform answered, or a text was redacted, under another conversation's mapping."""


class PiiSession:
    """Redacts and restores across the turns of one conversation.

    Keep one session per conversation: values seen before keep their
    placeholder, and :meth:`restore` knows every placeholder handed out.
    """

    def __init__(
        self,
        *,
        level: PiiLevel = "strict",
        mapping: Mapping[str, str] | None = None,
        mapping_id: str | None = None,
        rest_api_client: Any = None,
    ) -> None:
        self.level: PiiLevel = level
        self._mapping: dict[str, str] = dict(mapping or {})
        self.mapping_id: str | None = mapping_id
        """The id the platform gave this conversation's mapping, sent back on
        every call so the mapping keeps it."""
        self._known: dict[str, str] = {}
        self._rest_api_client = rest_api_client

    @property
    def mapping(self) -> dict[str, str]:
        """A copy of every placeholder this session handed out, with its value."""
        return dict(self._mapping)

    def _client(self) -> Any:
        if self._rest_api_client is None:
            self._rest_api_client = _http_client()
        return self._rest_api_client

    def _body(
        self,
        texts: list[str] | None,
        messages: list[Any] | None,
    ) -> dict[str, Any]:
        if texts is None and messages is None:
            raise ValueError("Pass texts or messages to redact")
        body: dict[str, Any] = {"level": self.level}
        if texts is not None:
            body["texts"] = list(texts)
        if messages is not None:
            body["messages"] = [_message_to_dict(message) for message in messages]
        if self._mapping:
            body["mapping"] = dict(self._mapping)
        if self.mapping_id:
            body["mappingId"] = self.mapping_id
        return body

    def _absorb(self, response: httpx.Response) -> RedactResult:
        _raise_for_status(response)
        result = _parse(response.json())
        if self.mapping_id and result.mapping_id != self.mapping_id:
            raise PiiMappingMismatchError(
                "The PII redaction answer belongs to another conversation's mapping"
            )
        self._mapping.update(result.mapping)
        if result.mapping_id:
            self.mapping_id = result.mapping_id
        result.mapping = dict(self._mapping)
        return result

    def redact(
        self,
        texts: list[str] | None = None,
        *,
        messages: list[Any] | None = None,
    ) -> RedactResult:
        """Redact texts or chat messages, keeping the numbering of earlier calls."""
        body = self._body(texts, messages)
        response = self._client().get_httpx_client().post(REDACT_PATH, json=body)
        return self._absorb(response)

    async def aredact(
        self,
        texts: list[str] | None = None,
        *,
        messages: list[Any] | None = None,
    ) -> RedactResult:
        """Async :meth:`redact`."""
        body = self._body(texts, messages)
        response = await self._client().get_async_httpx_client().post(
            REDACT_PATH, json=body
        )
        return self._absorb(response)

    def _pending(self, texts: list[str]) -> list[list[str]]:
        """The texts not redacted yet in this session, split into batches the
        endpoint accepts in one call."""
        unique = list(dict.fromkeys(text for text in texts if text and text not in self._known))
        batches: list[list[str]] = []
        batch: list[str] = []
        size = 0
        for text in unique:
            length = len(text.encode("utf-16-le")) // 2
            if batch and (len(batch) >= _MAX_ITEMS or size + length > _MAX_CHARACTERS):
                batches.append(batch)
                batch, size = [], 0
            batch.append(text)
            size += length
        if batch:
            batches.append(batch)
        return batches

    def _learn(self, originals: list[str], redacted: list[str] | None) -> None:
        for original, text in zip(originals, redacted or []):
            self._known[original] = text

    def remember(self, original: str, redacted: str) -> None:
        """Record that ``original`` redacts to ``redacted``.

        The wrappers call this with each restored model answer and the model's
        own text, so sending that answer back in the history costs no call.
        """
        if original and original != redacted:
            self._known[original] = redacted

    def redact_texts(self, texts: list[str]) -> list[str]:
        """Redact a list of strings, answering them in the same order.

        A text this session already redacted is answered from memory, so a
        growing conversation history is only sent once.
        """
        for batch in self._pending(texts):
            self._learn(batch, self.redact(batch).texts)
        return [self._known.get(text, text) for text in texts]

    async def aredact_texts(self, texts: list[str]) -> list[str]:
        for batch in self._pending(texts):
            self._learn(batch, (await self.aredact(batch)).texts)
        return [self._known.get(text, text) for text in texts]

    def redact_openai_messages(self, messages: list[Any]) -> list[dict[str, Any]]:
        """Copies of OpenAI chat messages with every text field redacted.

        Message content, text parts and tool call arguments are redacted;
        roles, ids and names are left as they are. The input is not modified.
        """
        copies = [_message_to_dict(message) for message in messages]
        slots = _openai_message_slots(copies)
        for (_, set_value), text in zip(
            slots, self.redact_texts([text for text, _ in slots])
        ):
            set_value(text)
        return copies

    async def aredact_openai_messages(self, messages: list[Any]) -> list[dict[str, Any]]:
        copies = [_message_to_dict(message) for message in messages]
        slots = _openai_message_slots(copies)
        redacted = await self.aredact_texts([text for text, _ in slots])
        for (_, set_value), text in zip(slots, redacted):
            set_value(text)
        return copies

    def _check_mapping_id(self, mapping_id: str | None) -> None:
        if mapping_id is not None and mapping_id != self.mapping_id:
            raise PiiMappingMismatchError(
                "This text was redacted under another conversation's mapping"
            )

    def restore(self, value: Any, *, mapping_id: str | None = None) -> Any:
        """Put the real values back into text or any structure.

        Pass the ``mapping_id`` the text was redacted under to refuse restoring
        it with another conversation's mapping.
        """
        self._check_mapping_id(mapping_id)
        return restore(value, self._mapping)

    def stream_restorer(
        self, *, json_mode: bool = False, mapping_id: str | None = None
    ) -> StreamRestorer:
        """A :class:`StreamRestorer` reading this session's mapping."""
        self._check_mapping_id(mapping_id)
        return StreamRestorer(self._mapping, json_mode=json_mode)
