"""`end_conversation()` sets the reserved `langwatch.conversation.ended` span
attribute, which a conversation-level online evaluation reads as the end of the
conversation. Spans come from a self-owned TracerProvider so the assertions do
not depend on the global provider langwatch.setup() left behind.
"""

from __future__ import annotations

import contextlib
import os
import warnings

import pytest
from opentelemetry import trace as trace_api
from opentelemetry.sdk import trace as trace_sdk
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
    InMemorySpanExporter,
)

import langwatch
from langwatch.attributes import AttributeKey
from langwatch.telemetry.span import LangWatchSpan
from langwatch.telemetry.tracing import LangWatchTrace

pytestmark = pytest.mark.unit

ENDED = "langwatch.conversation.ended"


@pytest.fixture(scope="module", autouse=True)
def _setup_langwatch():
    prev_env_api_key = os.environ.get("LANGWATCH_API_KEY")
    prev_api_key = getattr(langwatch, "_api_key", None)
    prev_endpoint = getattr(langwatch, "_endpoint", None)

    os.environ["LANGWATCH_API_KEY"] = "test-key-for-end-conversation"
    langwatch._api_key = "test-key-for-end-conversation"
    langwatch._endpoint = "http://localhost:5560"
    with contextlib.suppress(Exception):
        langwatch.setup()
    try:
        yield
    finally:
        if prev_env_api_key is None:
            os.environ.pop("LANGWATCH_API_KEY", None)
        else:
            os.environ["LANGWATCH_API_KEY"] = prev_env_api_key
        langwatch._api_key = prev_api_key
        langwatch._endpoint = prev_endpoint


@pytest.fixture
def exporter() -> InMemorySpanExporter:
    return InMemorySpanExporter()


@pytest.fixture
def tracer(exporter: InMemorySpanExporter) -> trace_api.Tracer:
    provider = trace_sdk.TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    return provider.get_tracer("test-end-conversation")


def _exported_attrs(exporter: InMemorySpanExporter) -> dict:
    spans = exporter.get_finished_spans()
    assert len(spans) == 1
    return dict(spans[0].attributes or {})


def test_attribute_key_is_the_reserved_name():
    assert AttributeKey.LangWatchConversationEnded == ENDED


# @scenario "Ending the conversation on a span sets the reserved attribute"
def test_span_end_conversation_sets_the_attribute(tracer, exporter):
    otel_span = tracer.start_span("turn")
    LangWatchSpan.wrap_otel_span(otel_span).end_conversation()
    otel_span.end()

    assert _exported_attrs(exporter).get(ENDED) is True


def test_trace_end_conversation_sets_the_attribute_on_the_root_span(tracer, exporter):
    otel_span = tracer.start_span("root")
    lw_trace = LangWatchTrace()
    lw_trace.root_span = LangWatchSpan.wrap_otel_span(otel_span, lw_trace)

    lw_trace.end_conversation()
    otel_span.end()

    assert _exported_attrs(exporter).get(ENDED) is True


# @scenario "Ending the conversation without a span reference marks the active span"
def test_module_end_conversation_marks_the_current_span(tracer, exporter):
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        with tracer.start_as_current_span("turn"):
            langwatch.end_conversation()

    assert _exported_attrs(exporter).get(ENDED) is True


# @scenario "Ending the conversation with no active span does nothing"
def test_module_end_conversation_without_a_span_does_not_raise():
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        langwatch.end_conversation()


class _PoppedBetweenReads(list):
    """A list the main thread emptied between a length check and an index."""

    def __len__(self) -> int:
        return 1

    def __getitem__(self, index):
        raise IndexError("list index out of range")


# @scenario "Ending the conversation with no active span does nothing"
def test_module_end_conversation_on_a_child_thread_survives_a_popped_main_span(
    monkeypatch,
):
    import threading

    from langwatch.telemetry import context as telemetry_context

    monkeypatch.setattr(
        telemetry_context, "main_thread_langwatch_span", _PoppedBetweenReads()
    )
    errors: list[BaseException] = []

    def run() -> None:
        try:
            langwatch.end_conversation()
        except BaseException as error:  # noqa: BLE001
            errors.append(error)

    thread = threading.Thread(target=run)
    thread.start()
    thread.join()

    assert errors == []
