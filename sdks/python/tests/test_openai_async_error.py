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


# A stream that sends one chunk, then the connection drops.
_FIRST_CHUNK = (
    b'data: {"id":"c","object":"chat.completion.chunk","created":0,'
    b'"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant",'
    b'"content":"he"},"finish_reason":null}]}\n\n'
)


class _BrokenStream(httpx.SyncByteStream, httpx.AsyncByteStream):
    def __iter__(self):
        yield _FIRST_CHUNK
        raise httpx.ReadError("connection dropped")

    async def __aiter__(self):
        yield _FIRST_CHUNK
        raise httpx.ReadError("connection dropped")


def _broken_stream(request: httpx.Request) -> httpx.Response:
    return httpx.Response(
        200, headers={"content-type": "text/event-stream"}, stream=_BrokenStream()
    )


@pytest.mark.asyncio
async def test_async_stream_failing_midway_records_llm_span(exporter):
    client = AsyncOpenAI(
        api_key="test",
        max_retries=0,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(_broken_stream)),
    )

    @langwatch.trace(tracer_provider=exporter.provider)
    async def run():
        langwatch.get_current_trace().autotrack_openai_calls(client)
        stream = await client.chat.completions.create(
            model="gpt-4o", messages=MESSAGES, stream=True
        )
        with pytest.raises(httpx.ReadError):
            async for _ in stream:
                pass

    await run()

    spans = _llm_spans(exporter)
    assert len(spans) == 1
    assert spans[0].status.status_code == StatusCode.ERROR


def test_sync_stream_failing_midway_records_llm_span(exporter):
    client = OpenAI(
        api_key="test",
        max_retries=0,
        http_client=httpx.Client(transport=httpx.MockTransport(_broken_stream)),
    )

    @langwatch.trace(tracer_provider=exporter.provider)
    def run():
        langwatch.get_current_trace().autotrack_openai_calls(client)
        stream = client.chat.completions.create(
            model="gpt-4o", messages=MESSAGES, stream=True
        )
        with pytest.raises(httpx.ReadError):
            for _ in stream:
                pass

    run()

    spans = _llm_spans(exporter)
    assert len(spans) == 1
    assert spans[0].status.status_code == StatusCode.ERROR


@pytest.mark.asyncio
async def test_async_error_with_tuple_messages_keeps_request_exception(exporter):
    client = _async_client()

    @langwatch.trace(tracer_provider=exporter.provider)
    async def run():
        langwatch.get_current_trace().autotrack_openai_calls(client)
        with pytest.raises(AuthenticationError):
            await client.chat.completions.create(
                model="gpt-4o", messages=tuple(MESSAGES)
            )

    await run()

    spans = _llm_spans(exporter)
    assert len(spans) == 1
    assert spans[0].status.status_code == StatusCode.ERROR
