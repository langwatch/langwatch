"""A stand-in for POST /api/v1/pii/redact that numbers a fixed set of values.

It follows the platform's contract: the mapping passed in keeps its numbers,
the same value gets the same placeholder, and the answer carries the full
mapping. Detection is a fixed list, since the client logic under test never
depends on how values are found.
"""

import asyncio
import json
import re
import time
from collections.abc import Callable
from typing import Any

import httpx

KNOWN_VALUES: list[tuple[str, str]] = [
    ("alice@acme.com", "EMAIL"),
    ("Alice Smith", "NAME"),
    ("Bob Jones", "NAME"),
    ("12 Main Street", "ADDRESS"),
    ("5551234", "PHONE"),
    ("1 Main St\nSpringfield", "ADDRESS"),
]


class FakePiiServer:
    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []
        self.answer_mapping_id: str | None = None
        """When set, every answer carries this mapping id instead of the right one."""
        self.rewrite: Callable[[dict[str, Any]], dict[str, Any]] | None = None
        """When set, rewrites the answer body before it is sent."""
        self.delay = 0.0
        """Seconds each answer waits, so calls that are not queued overlap."""
        self._issued = 0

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
        if self.delay:
            time.sleep(self.delay)
        return self._answer(request)

    async def async_handler(self, request: httpx.Request) -> httpx.Response:
        if self.delay:
            await asyncio.sleep(self.delay)
        return self._answer(request)

    def _issue_mapping_id(self) -> str:
        self._issued += 1
        return f"pii_map_test{self._issued}"

    def _answer(self, request: httpx.Request) -> httpx.Response:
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
            self.answer_mapping_id or body.get("mappingId") or self._issue_mapping_id()
        )
        answer["entities"] = []
        if self.rewrite is not None:
            answer = self.rewrite(answer)
        return httpx.Response(200, json=answer)


class FakeRestClient:
    """The two methods the PII session uses from the generated client."""

    def __init__(self, server: FakePiiServer) -> None:
        self._sync = httpx.Client(
            base_url="http://langwatch.test", transport=httpx.MockTransport(server.handler)
        )
        self._async = httpx.AsyncClient(
            base_url="http://langwatch.test",
            transport=httpx.MockTransport(server.async_handler),
        )

    def get_httpx_client(self) -> httpx.Client:
        return self._sync

    def get_async_httpx_client(self) -> httpx.AsyncClient:
        return self._async
