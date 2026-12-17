"""add_evaluation sends OpenTelemetry's gen_ai.evaluation.result span event with LangWatch's
langwatch.evaluation.* extension. See specs/evaluations/sdk-evaluation-event.feature.
"""

from typing import List, Sequence

import pytest
from opentelemetry.sdk.trace import ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import (
    SimpleSpanProcessor,
    SpanExporter,
    SpanExportResult,
)

import langwatch
from langwatch.domain import Money

pytestmark = pytest.mark.unit


class _InMemoryExporter(SpanExporter):
    def __init__(self):
        self.spans: List[ReadableSpan] = []

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        self.spans.extend(spans)
        return SpanExportResult.SUCCESS

    def shutdown(self):
        pass


def _evaluation_events(**kwargs):
    exporter = _InMemoryExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))

    with langwatch.trace(name="caller", tracer_provider=provider) as trace:
        with trace.span(name="answer") as span:
            span.add_evaluation(**kwargs)

    answer = next(s for s in exporter.spans if s.name == "answer")
    return [
        dict(event.attributes or {})
        for event in answer.events
        if event.name == "gen_ai.evaluation.result"
    ]


# @scenario "The Python SDK sends add_evaluation as a gen_ai.evaluation.result span event"
def test_add_evaluation_sends_a_gen_ai_evaluation_result_event():
    events = _evaluation_events(
        name="answer relevancy",
        type="custom/relevancy",
        passed=True,
        score=0.92,
        label="relevant",
        details="It answers the question.",
    )

    assert len(events) == 1
    event = events[0]
    assert event.pop("langwatch.evaluation.id").startswith("eval_")
    assert event == {
        "gen_ai.evaluation.name": "answer relevancy",
        "gen_ai.evaluation.score.value": 0.92,
        "gen_ai.evaluation.score.label": "relevant",
        "gen_ai.evaluation.explanation": "It answers the question.",
        "langwatch.evaluation.type": "custom/relevancy",
        "langwatch.evaluation.status": "processed",
        "langwatch.evaluation.passed": True,
    }


def test_add_evaluation_keeps_a_given_evaluation_id_and_status():
    [event] = _evaluation_events(
        name="pii", evaluation_id="eval_given", status="skipped", is_guardrail=True
    )

    assert event["langwatch.evaluation.id"] == "eval_given"
    assert event["langwatch.evaluation.status"] == "skipped"
    assert event["langwatch.evaluation.is_guardrail"] is True
    assert "langwatch.evaluation.passed" not in event


# @scenario "The Python SDK sends a cost and an error on the event"
def test_add_evaluation_sends_a_cost_and_an_error():
    try:
        raise TimeoutError("judge took too long")
    except TimeoutError as error:
        [event] = _evaluation_events(
            name="judge", status="error", cost=Money(currency="USD", amount=0.002), error=error
        )

    assert event["langwatch.evaluation.cost.amount"] == 0.002
    assert event["langwatch.evaluation.cost.currency"] == "USD"
    assert event["error.type"] == "TimeoutError"
    assert event["exception.message"] == "TimeoutError('judge took too long')"
    assert "judge took too long" in event["exception.stacktrace"]


def test_add_evaluation_reads_a_bare_number_cost_as_us_dollars():
    [event] = _evaluation_events(name="judge", cost=0.5)

    assert event["langwatch.evaluation.cost.amount"] == 0.5
    assert event["langwatch.evaluation.cost.currency"] == "USD"


def test_add_evaluation_sends_no_older_custom_event():
    exporter = _InMemoryExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))

    with langwatch.trace(name="caller", tracer_provider=provider) as trace:
        with trace.span(name="answer") as span:
            span.add_evaluation(name="judge", passed=True)

    names = [event.name for s in exporter.spans for event in s.events]
    assert "langwatch.evaluation.custom" not in names
