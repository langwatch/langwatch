"""Public decorator input capture using a local OpenTelemetry exporter."""

import json
from functools import partial, singledispatch

import pytest
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

import langwatch

pytestmark = pytest.mark.unit


@pytest.fixture(params=["trace", "span"])
def tracing(request, monkeypatch):
    monkeypatch.delenv("LANGWATCH_API_KEY", raising=False)
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    try:
        with langwatch.trace(name="parent", tracer_provider=provider) as parent:
            decorator = (
                partial(langwatch.trace, tracer_provider=provider)
                if request.param == "trace"
                else partial(langwatch.span, trace=parent)
            )
            yield decorator, exporter
    finally:
        provider.shutdown()


# @scenario "Variadic arguments stay grouped without occupying keyword-only parameters"
@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["sync", "async", "generator", "async_generator"])
@pytest.mark.parametrize("kwargs", [{}, {"mode": "brief", "tag": "example"}])
async def test_variadic_arguments_preserve_the_supplied_inputs(tracing, kind, kwargs):
    decorator, exporter = tracing

    def sync(prefix, /, *messages, mode="summary", **options):
        return prefix, messages, mode, options

    async def asynchronous(prefix, /, *messages, mode="summary", **options):
        return prefix, messages, mode, options

    def generator(prefix, /, *messages, mode="summary", **options):
        yield prefix, messages, mode, options

    async def async_generator(prefix, /, *messages, mode="summary", **options):
        yield prefix, messages, mode, options

    functions = {
        "sync": sync,
        "async": asynchronous,
        "generator": generator,
        "async_generator": async_generator,
    }
    wrapped = decorator()(functions[kind])
    result = wrapped("request", "a", "b", "c", **kwargs)
    if kind == "async":
        result = await result
    elif kind == "generator":
        (result,) = result
    elif kind == "async_generator":
        (result,) = [item async for item in result]

    expected_options = {"tag": "example"} if kwargs else {}
    assert result == (
        "request",
        ("a", "b", "c"),
        kwargs.get("mode", "summary"),
        expected_options,
    )
    span = exporter.get_finished_spans()[-1]
    assert json.loads(span.attributes["langwatch.input"]) == {
        "type": "json",
        "value": {"prefix": "request", "messages": ["a", "b", "c"], **kwargs},
    }


# @scenario "Ordinary positional and keyword arguments retain their recorded shape"
def test_ordinary_arguments_retain_their_shape(tracing):
    decorator, exporter = tracing

    @decorator()
    def operation(first, /, second, *, mode="summary", **options):
        return first, second, mode, options

    operation("a", second="b", tag="example")
    span = exporter.get_finished_spans()[-1]
    assert json.loads(span.attributes["langwatch.input"])["value"] == {
        "first": "a",
        "second": "b",
        "tag": "example",
    }


# @scenario "Omitted defaults and empty variadic arguments stay absent"
def test_omitted_defaults_and_empty_variadic_arguments_stay_absent(tracing):
    decorator, exporter = tracing

    @decorator()
    def operation(prefix="request", *messages, mode="summary", **options):
        return prefix, messages, mode, options

    operation(tag="example")
    span = exporter.get_finished_spans()[-1]
    assert json.loads(span.attributes["langwatch.input"])["value"] == {"tag": "example"}


# @scenario "Decorated methods preserve variadic inputs without recording self"
def test_methods_preserve_variadic_inputs_and_names(tracing):
    decorator, exporter = tracing

    class Agent:
        @decorator()
        def run(self, *messages, mode="summary"):
            return messages, mode

    Agent().run("a", "b", "c")
    span = exporter.get_finished_spans()[-1]
    assert span.name == "Agent.run"
    assert json.loads(span.attributes["langwatch.input"])["value"] == {
        "messages": ["a", "b", "c"]
    }


# @scenario "Explicit input and disabled capture take precedence over automatic capture"
@pytest.mark.parametrize(
    "settings, expected",
    [
        ({"capture_input": False}, None),
        (
            {"input": {"type": "json", "value": {"manual": True}}},
            {"type": "json", "value": {"manual": True}},
        ),
    ],
)
def test_explicit_capture_settings_take_precedence(tracing, settings, expected):
    decorator, exporter = tracing

    @decorator(**settings)
    def operation(*messages, mode="summary"):
        return messages, mode

    operation("a", "b", "c")
    span = exporter.get_finished_spans()[-1]
    recorded = span.attributes.get("langwatch.input")
    assert (json.loads(recorded) if recorded is not None else None) == expected


# @scenario "Dispatched calls can accept more arguments than the advertised signature"
@pytest.mark.parametrize(
    "settings, expected",
    [
        ({}, {"type": "json", "value": {"value": "a"}}),
        ({"capture_input": False}, None),
        (
            {"input": {"type": "json", "value": {"manual": True}}},
            {"type": "json", "value": {"manual": True}},
        ),
    ],
)
def test_dispatched_calls_preserve_results_and_capture_settings(
    tracing, settings, expected
):
    decorator, exporter = tracing

    @singledispatch
    def operation(value):
        return value

    @operation.register(str)
    def concatenate(value, suffix):
        return value + suffix

    wrapped = decorator(**settings)(operation)
    assert wrapped("a", "b") == "ab"
    span = exporter.get_finished_spans()[-1]
    recorded = span.attributes.get("langwatch.input")
    assert (json.loads(recorded) if recorded is not None else None) == expected
