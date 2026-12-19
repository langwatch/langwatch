"""A failed autotracked OpenAI request still records an errored LLM span.

The async tracers used to await the original create call outside their
try block, so an exception left the span open and never exported it.
See specs/python-sdk/openai-tracer-async-error.feature.
"""

from typing import Any

import httpx
import pytest
from openai import AsyncOpenAI, AuthenticationError, OpenAI
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
    InMemorySpanExporter,
)
from opentelemetry.trace import StatusCode

import langwatch

MESSAGES: list[Any] = [{"role": "user", "content": "hi"}]


def _unauthorized(request: httpx.Request) -> httpx.Response:
    return httpx.Response(
        401,
        json={"error": {"message": "bad key", "type": "invalid_request_error"}},
    )


@pytest.fixture
def exporter():
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    exporter.provider = provider  # type: ignore[attr-defined]
    yield exporter
    provider.shutdown()


def _llm_spans(exporter: InMemorySpanExporter):
    return [
        span
        for span in exporter.get_finished_spans()
        if (span.attributes or {}).get("langwatch.span.type") == "llm"
    ]


def _async_client() -> AsyncOpenAI:
    return AsyncOpenAI(
        api_key="test",
        max_retries=0,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(_unauthorized)),
    )


@pytest.mark.asyncio
async def test_async_chat_completion_error_records_llm_span(exporter):
    client = _async_client()

    @langwatch.trace(tracer_provider=exporter.provider)
    async def run():
        langwatch.get_current_trace().autotrack_openai_calls(client)
        with pytest.raises(AuthenticationError):
            await client.chat.completions.create(model="gpt-4o", messages=MESSAGES)

    await run()

    spans = _llm_spans(exporter)
    assert len(spans) == 1
    assert spans[0].status.status_code == StatusCode.ERROR


@pytest.mark.asyncio
async def test_async_legacy_completion_error_records_llm_span(exporter):
    client = _async_client()

    @langwatch.trace(tracer_provider=exporter.provider)
    async def run():
        langwatch.get_current_trace().autotrack_openai_calls(client)
        with pytest.raises(AuthenticationError):
            await client.completions.create(model="gpt-3.5-turbo-instruct", prompt="hi")

    await run()

    spans = _llm_spans(exporter)
    assert len(spans) == 1
    assert spans[0].status.status_code == StatusCode.ERROR


def test_sync_chat_completion_error_records_llm_span(exporter):
    client = OpenAI(
        api_key="test",
        max_retries=0,
        http_client=httpx.Client(transport=httpx.MockTransport(_unauthorized)),
    )

    @langwatch.trace(tracer_provider=exporter.provider)
    def run():
        langwatch.get_current_trace().autotrack_openai_calls(client)
        with pytest.raises(AuthenticationError):
            client.chat.completions.create(model="gpt-4o", messages=MESSAGES)

    run()

    spans = _llm_spans(exporter)
    assert len(spans) == 1
    assert spans[0].status.status_code == StatusCode.ERROR
