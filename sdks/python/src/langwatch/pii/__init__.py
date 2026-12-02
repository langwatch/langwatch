"""Redact PII with numbered placeholders and put the real values back.

The model sees ``[NAME_1]`` instead of a name. The same value always gets the
same placeholder within a session, and restoring swaps the placeholders back
on the client, so tools can run with real values and the user reads a real
answer.

::

    import langwatch

    session = langwatch.pii.session()
    result = session.redact(["Email Alice at alice@acme.com"])
    result.texts      # ["Email [NAME_1] at [EMAIL_1]"]
    session.restore("Done, [NAME_1] got it")  # "Done, Alice got it"

``wrap_openai`` does this around every chat completion, and
``langwatch.pii.langchain.PIIPseudonymizeMiddleware`` around every model call
of a LangChain agent.
"""

from collections.abc import Mapping
from typing import Any

from ._restore import (
    PLACEHOLDER_PATTERN,
    StreamRestorer,
    restore,
    restore_json_text,
    restore_text,
)
from ._session import (
    PiiEntity,
    PiiLevel,
    PiiMappingMismatchError,
    PiiRedactionIncompleteError,
    PiiSession,
    RedactResult,
)
from .openai import PiiOpenAI, PiiUncoveredEndpointError, wrap_openai


def session(
    *,
    level: PiiLevel = "strict",
    mapping: Mapping[str, str] | None = None,
    mapping_id: str | None = None,
) -> PiiSession:
    """Start a session that keeps one mapping across the turns of a conversation.

    Pass the ``mapping`` and ``mapping_id`` of an earlier session to continue it.
    """
    return PiiSession(level=level, mapping=mapping, mapping_id=mapping_id)


def redact(
    texts: list[str] | None = None,
    *,
    messages: list[Any] | None = None,
    mapping: Mapping[str, str] | None = None,
    mapping_id: str | None = None,
    level: PiiLevel = "strict",
) -> RedactResult:
    """Redact texts or chat messages once.

    Pass the ``mapping`` of an earlier call to keep its numbering. The result's
    ``mapping`` holds every placeholder, earlier ones included.
    """
    return PiiSession(level=level, mapping=mapping, mapping_id=mapping_id).redact(
        texts, messages=messages
    )


async def aredact(
    texts: list[str] | None = None,
    *,
    messages: list[Any] | None = None,
    mapping: Mapping[str, str] | None = None,
    mapping_id: str | None = None,
    level: PiiLevel = "strict",
) -> RedactResult:
    """Async :func:`redact`."""
    return await PiiSession(
        level=level, mapping=mapping, mapping_id=mapping_id
    ).aredact(
        texts, messages=messages
    )


__all__ = [
    "PLACEHOLDER_PATTERN",
    "PiiEntity",
    "PiiLevel",
    "PiiMappingMismatchError",
    "PiiOpenAI",
    "PiiRedactionIncompleteError",
    "PiiSession",
    "PiiUncoveredEndpointError",
    "RedactResult",
    "StreamRestorer",
    "aredact",
    "redact",
    "restore",
    "restore_json_text",
    "restore_text",
    "session",
    "wrap_openai",
]
