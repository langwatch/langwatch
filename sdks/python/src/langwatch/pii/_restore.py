"""Client-side restore of numbered PII placeholders.

Redaction runs on the platform. Restoring is plain text work done here: every
placeholder the mapping knows is swapped back for its value, and placeholders
it does not know are left as they are.
"""

import json
import re
from collections.abc import Mapping
from typing import Any

PLACEHOLDER_PATTERN = re.compile(r"\[[A-Z][A-Z0-9_]*_[1-9][0-9]*\]")
"""A numbered placeholder such as ``[NAME_1]`` or ``[EMAIL_2]``."""

_RESTORABLE = re.compile(r"\[([A-Z][A-Z0-9_]*_[1-9][0-9]*)((?:_LITERAL)*)\]")
"""A placeholder, or one the platform escaped because the input already held
it as text (``[NAME_1_LITERAL]``). Restoring takes one ``_LITERAL`` off, so
the text comes back as it was typed and never turns into a mapped value."""

_PARTIAL_PLACEHOLDER = re.compile(r"\[(?:[A-Z][A-Z_0-9]*)?\Z")
_MAX_PLACEHOLDER_LENGTH = 64


def restore_text(text: str, mapping: Mapping[str, str]) -> str:
    """Put the real values back into plain text."""
    if "[" not in text:
        return text
    def replace(match: "re.Match[str]") -> str:
        if match.group(2):
            return f"[{match.group(1)}{match.group(2)[len('_LITERAL'):]}]"
        return mapping.get(match.group(0), match.group(0))

    return _RESTORABLE.sub(replace, text)


def restore_json_text(text: str, mapping: Mapping[str, str]) -> str:
    """Put the real values back into JSON text, such as tool call arguments.

    Each value is escaped for a JSON string, so a value holding a quote or a
    newline keeps the JSON valid. The rest of the text is untouched, which
    also makes this safe on a partial JSON chunk from a stream.
    """
    if "[" not in text:
        return text

    def replace(match: "re.Match[str]") -> str:
        if match.group(2):
            return f"[{match.group(1)}{match.group(2)[len('_LITERAL'):]}]"
        value = mapping.get(match.group(0))
        if value is None:
            return match.group(0)
        return json.dumps(value, ensure_ascii=False)[1:-1]

    return _RESTORABLE.sub(replace, text)


def _looks_like_json(text: str) -> bool:
    stripped = text.strip()
    if not stripped or stripped[0] not in "{[":
        return False
    try:
        json.loads(stripped)
    except ValueError:
        return False
    return True


def restore(value: Any, mapping: Mapping[str, str]) -> Any:
    """Restore placeholders in text or in any structure.

    Strings are restored as text, JSON strings (tool call arguments) keep valid
    JSON, and dicts (keys included), lists and tuples are walked to the leaves.
    Other values come back unchanged. The input is never modified in place.
    The mapping holds text only, so a number the platform redacted comes back
    as a string (``"phone": "5551234"``).
    """
    if isinstance(value, str):
        if _looks_like_json(value):
            return restore_json_text(value, mapping)
        return restore_text(value, mapping)
    if isinstance(value, Mapping):
        return {
            restore_text(key, mapping) if isinstance(key, str) else key: restore(item, mapping)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [restore(item, mapping) for item in value]
    if isinstance(value, tuple):
        return tuple(restore(item, mapping) for item in value)
    return value


class StreamRestorer:
    """Restores placeholders in a stream of text chunks.

    A placeholder can arrive split across chunks (``[NA`` then ``ME_1]``). Text
    from an unclosed ``[`` is held back until the ``]`` arrives or it can no
    longer be a placeholder, so a placeholder is never emitted half restored.
    Call :meth:`flush` when the stream ends to emit what is still held.
    """

    def __init__(self, mapping: Mapping[str, str], *, json_mode: bool = False) -> None:
        self._mapping = mapping
        self._json_mode = json_mode
        self._pending = ""

    def _restore(self, text: str) -> str:
        if self._json_mode:
            return restore_json_text(text, self._mapping)
        return restore_text(text, self._mapping)

    def push(self, chunk: str) -> str:
        """Add a chunk and answer the text that is safe to emit now."""
        text = self._pending + (chunk or "")
        self._pending = ""
        start = text.rfind("[")
        if start != -1:
            tail = text[start:]
            if (
                len(tail) < _MAX_PLACEHOLDER_LENGTH
                and _PARTIAL_PLACEHOLDER.match(tail) is not None
            ):
                self._pending = tail
                text = text[:start]
        return self._restore(text)

    def flush(self) -> str:
        """Emit whatever is still held back."""
        text, self._pending = self._pending, ""
        return self._restore(text)


def merge_mappings(*mappings: Mapping[str, str] | None) -> dict[str, str]:
    merged: dict[str, str] = {}
    for mapping in mappings:
        if mapping:
            merged.update(mapping)
    return merged


__all__: list[str] = [
    "PLACEHOLDER_PATTERN",
    "StreamRestorer",
    "restore",
    "restore_json_text",
    "restore_text",
]
