"""Evaluate requests carry the trace and span ids the trace is exported with (issue 10884)."""

import json
from unittest.mock import patch

import httpx
import pytest
from opentelemetry import trace
from opentelemetry.trace import (
    NonRecordingSpan,
    SpanContext,
    TraceFlags,
    format_span_id,
)

import langwatch.evaluation
from langwatch.evaluation import _prepare_data, async_evaluate, evaluate

TRACE_ID = "0af7651916cd43dd8448eb211c80319c"
SPAN_ID = "00f067aa0ba902b7"
DATA = {"input": "q", "output": "q", "expected_output": "q"}


@pytest.fixture(autouse=True)
def _local_endpoint(monkeypatch):
    monkeypatch.setenv("LANGWATCH_ENDPOINT", "http://127.0.0.1:9")


def _zero_led_span() -> NonRecordingSpan:
    return NonRecordingSpan(
        SpanContext(
            trace_id=int(TRACE_ID, 16),
            span_id=int(SPAN_ID, 16),
            is_remote=False,
            trace_flags=TraceFlags(TraceFlags.SAMPLED),
        )
    )


def _recording_transport(sent: list) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(200, json={"status": "processed", "passed": True})

    return httpx.MockTransport(handler)


def _recording_span_ids(seen: list):
    """Note the span the request is built in: the evaluation's own span."""
    real = langwatch.evaluation._prepare_data

    def spy(*args, **kwargs):
        seen.append(format_span_id(trace.get_current_span().get_span_context().span_id))
        return real(*args, **kwargs)

    return patch("langwatch.evaluation._prepare_data", side_effect=spy)


class TestFullTraceIds:
    # @scenario "The evaluate request carries the 32-character trace id and the 16-character span id"
    def test_request_carries_zero_led_ids_in_full(self):
        with trace.use_span(_zero_led_span()):
            body = _prepare_data(slug="langevals/exact_match", name=None, data=DATA)[
                "json"
            ]

        assert body["trace_id"] == TRACE_ID
        assert body["span_id"] == SPAN_ID
        assert body["data"]["trace_id"] == TRACE_ID
        assert body["data"]["span_id"] == SPAN_ID

    # @scenario "evaluate and async_evaluate send the full trace id, guardrails included"
    @pytest.mark.parametrize("as_guardrail", [False, True])
    def test_evaluate_sends_full_trace_id(self, as_guardrail):
        sent: list = []
        span_ids: list = []
        transport = _recording_transport(sent)
        with (
            _recording_span_ids(span_ids),
            patch(
                "langwatch.evaluation.create_client",
                side_effect=lambda **kwargs: httpx.Client(transport=transport),
            ),
            trace.use_span(_zero_led_span()),
        ):
            evaluate("langevals/exact_match", data=DATA, as_guardrail=as_guardrail)

        assert [body["trace_id"] for body in sent] == [TRACE_ID]
        assert [body["span_id"] for body in sent] == span_ids

    # @scenario "evaluate and async_evaluate send the full trace id, guardrails included"
    @pytest.mark.parametrize("as_guardrail", [False, True])
    @pytest.mark.asyncio
    async def test_async_evaluate_sends_full_trace_id(self, as_guardrail):
        sent: list = []
        span_ids: list = []
        transport = _recording_transport(sent)
        with (
            _recording_span_ids(span_ids),
            patch(
                "langwatch.evaluation.create_async_client",
                side_effect=lambda **kwargs: httpx.AsyncClient(transport=transport),
            ),
            trace.use_span(_zero_led_span()),
        ):
            await async_evaluate(
                "langevals/exact_match", data=DATA, as_guardrail=as_guardrail
            )

        assert [body["trace_id"] for body in sent] == [TRACE_ID]
        assert [body["span_id"] for body in sent] == span_ids
