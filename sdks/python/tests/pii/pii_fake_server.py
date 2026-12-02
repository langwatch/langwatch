"""A stand-in for POST /api/v1/pii/redact that numbers a fixed set of values.

It follows the platform's contract: the mapping passed in keeps its numbers,
the same value gets the same placeholder, and the answer carries the full
mapping. Detection is a fixed list, since the client logic under test never
depends on how values are found.
"""

import json
import re
from typing import Any

import httpx

KNOWN_VALUES: list[tuple[str, str]] = [
    ("alice@acme.com", "EMAIL"),
    ("Alice Smith", "NAME"),
    ("Bob Jones", "NAME"),
    ("12 Main Street", "ADDRESS"),
]


class FakePiiServer:
    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []
        self.answer_mapping_id: str | None = None
        """When set, every answer carries this mapping id instead of the right one."""

    def _redact(self, text: str, mapping: dict[str, str]) -> str:
        text = re.sub(
            r"\[([A-Z][A-Z0-9_]*_[1-9][0-9]*(?:_LITERAL)*)\]",
            lambda match: f"[{match.group(1)}_LITERAL]",
            text,
        )
        by_value = {value: placeholder for placeholder, value in mapping.items()}
        for value, kind in KNOWN_VALUES:
            if value not in text:
                continue
            placeholder = by_value.get(value)
            if placeholder is None:
                count = sum(1 for key in mapping if key.startswith(f"[{kind}_"))
                placeholder = f"[{kind}_{count + 1}]"
                mapping[placeholder] = value
                by_value[value] = placeholder
            text = text.replace(value, placeholder)
        return text

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path == "/api/v1/pii/redact"
        body = json.loads(request.content)
        self.requests.append(body)
        mapping: dict[str, str] = dict(body.get("mapping") or {})
        answer: dict[str, Any] = {}
        if "texts" in body:
            answer["texts"] = [self._redact(text, mapping) for text in body["texts"]]
        if "messages" in body:
            messages = []
            for message in body["messages"]:
                message = dict(message)
                if isinstance(message.get("content"), str):
                    message["content"] = self._redact(message["content"], mapping)
                messages.append(message)
            answer["messages"] = messages
        answer["mapping"] = mapping
        answer["mappingId"] = (
            self.answer_mapping_id or body.get("mappingId") or "pii_map_test1"
        )
        answer["entities"] = []
        return httpx.Response(200, json=answer)


class FakeRestClient:
    """The two methods the PII session uses from the generated client."""

    def __init__(self, server: FakePiiServer) -> None:
        transport = httpx.MockTransport(server.handler)
        self._sync = httpx.Client(base_url="http://langwatch.test", transport=transport)
        self._async = httpx.AsyncClient(
            base_url="http://langwatch.test", transport=transport
        )

    def get_httpx_client(self) -> httpx.Client:
        return self._sync

    def get_async_httpx_client(self) -> httpx.AsyncClient:
        return self._async
