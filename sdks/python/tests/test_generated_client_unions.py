"""
The generated client reads every value its types allow.

The generator read a list of constants one by one and returned or raised on the
first, so a span type was only ever "span" and an evaluation only "scheduled". It
also dropped models that a trace's spans import, so no trace with a span was read.
"""

import importlib.util
import json
from pathlib import Path
from types import ModuleType
from typing import Any

import httpx
import pytest

from langwatch.generated import langwatch_rest_api_client as generated
from langwatch.generated.langwatch_rest_api_client import Client, models
from langwatch.generated.langwatch_rest_api_client.api.analytics import (
    post_api_analytics_timeseries,
)
from langwatch.generated.langwatch_rest_api_client.api.evaluations import (
    post_api_evaluations_batch_log_results,
)
from langwatch.generated.langwatch_rest_api_client.api.query import post_api_v1_query
from langwatch.generated.langwatch_rest_api_client.api.traces import get_api_trace_id
from langwatch.generated.langwatch_rest_api_client.api.triggers import (
    get_api_triggers,
    post_api_triggers,
)

pytestmark = pytest.mark.unit

SPAN_TYPES = [
    "span", "llm", "chain", "tool", "agent", "rag", "guardrail", "evaluation", "workflow",
    "component", "module", "server", "client", "producer", "consumer", "task", "unknown",
]  # fmt: skip
EVALUATION_STATUSES = ["scheduled", "in_progress", "error", "skipped", "processed"]
RESULT_STATUSES = ["processed", "skipped", "error"]
TIME_PERIODS = [1, 5, 15, 30, 60, 1440]
ROLES = ["system", "developer", "user", "assistant", "function", "tool", "unknown"]

SPAN = {"span_id": "s", "trace_id": "t", "timestamps": {"started_at": 1, "finished_at": 2}}
EVALUATION = {
    "evaluation_id": "e",
    "evaluator_id": "langevals/llm_boolean",
    "name": "Helpful",
    "timestamps": {"started_at": 1, "finished_at": 2},
}
ALERT = {"threshold": 5, "operator": "gt", "seriesName": "errors"}
QUERY = {"sql": "SELECT count() FROM traces"}
TIMESERIES = {
    "startDate": 1,
    "endDate": 2,
    "timeZone": "UTC",
    "series": [{"metric": "metadata.trace_id", "aggregation": "cardinality"}],
}
IMAGE_URL = {"url": "https://example.com/a.png"}
SOURCE = {"value": "aGk="}
LOG_ITEM = {"evaluator": "exact", "index": 0}
LOG_TARGET = {"id": "target", "name": "Target"}
WINDOW = {"start": "2026-12-17", "end": "2026-12-24"}

SCENARIO_MESSAGE = "PostApiScenarioEventsBodyType2MessagesItemType2"

# One row per kind of field: the model, its other fields, the constant field and all it takes.
CONSTANTS = [
    ("GetApiTraceIdResponse200SpansItemType2", SPAN, "type", SPAN_TYPES),
    ("TraceSpansItemType2", SPAN, "type", SPAN_TYPES),
    ("Evaluation", EVALUATION, "status", EVALUATION_STATUSES),
    ("SpanInputOutputType1ValueItem", {}, "role", ROLES),
    ("SpanInputOutputType2Value", {}, "status", RESULT_STATUSES),
    ("SpanInputOutputType3Value", {}, "status", RESULT_STATUSES),
    ("GetApiTriggersResponse200ItemGraphAlertType0", ALERT, "timePeriod", TIME_PERIODS),
    ("PostApiTriggersBodyType0GraphAlert", ALERT, "timePeriod", TIME_PERIODS),
    ("PatchApiTriggersByIdBodyGraphAlert", ALERT, "timePeriod", TIME_PERIODS),
    ("PostApiV1QueryBody", QUERY, "granularitySeconds", [1, 60, 3600, 86400, 604800]),
    ("PostApiAnalyticsTimeseriesBody", TIMESERIES, "timeScale", ["full", 1, 60, 1440]),
    ("PostApiAnalyticsBody", TIMESERIES, "timeScale", ["full", 1, 60, 1440]),
    ("PostApiEvaluationsBatchLogResultsBodyEvaluationsItem", LOG_ITEM, "status", RESULT_STATUSES),
    (
        "PostApiEvaluationsBatchLogResultsBodyTargetsType0Item",
        LOG_TARGET,
        "type",
        ["prompt", "agent", "evaluator", "workflow", "custom"],
    ),
    ("PostApiMonitorsEstimateResponse200Type0Window", WINDOW, "days", [1, 7]),
    (SCENARIO_MESSAGE, {}, "role", ROLES),
    (
        "SpanInputOutputType1ValueItemContentType0Type1ItemType2ImageUrl",
        IMAGE_URL,
        "detail",
        ["auto", "low", "high"],
    ),
    (
        "SpanInputOutputType1ValueItemContentType0Type1ItemType9Source",
        SOURCE,
        "type",
        ["url", "data"],
    ),
]
EACH_CONSTANT = [
    pytest.param(name, {**fields, key: value}, key, id=f"{name}.{key}={value}")
    for name, fields, key, values in CONSTANTS
    for value in values
]


# @scenario A field that takes a list of constants reads each of them
@pytest.mark.parametrize(("name", "payload", "key"), EACH_CONSTANT)
def test_reads_each_constant_and_writes_it_back(
    name: str, payload: dict[str, Any], key: str
) -> None:
    parsed = getattr(models, name).from_dict(payload)

    assert parsed.to_dict() == payload


# @scenario A constant the API does not publish is refused by name
def test_names_the_values_it_takes_when_it_refuses_one() -> None:
    with pytest.raises(ValueError, match="status must be one of 'scheduled'.*got 'paused'"):
        models.Evaluation.from_dict({**EVALUATION, "status": "paused"})


def client_answering(answer: Any) -> Client:
    transport = httpx.MockTransport(lambda _request: httpx.Response(200, json=answer))
    return Client(base_url="https://example.com", httpx_args={"transport": transport})


INPUTS: list[dict[str, Any]] = [
    {"type": "text", "value": "hello"},
    {
        "type": "chat_messages",
        "value": [
            {"role": "system", "content": "Be brief."},
            {"role": "assistant", "content": None, "tool_calls": [
                {"id": "c", "type": "function", "function": {"name": "f", "arguments": "{}"}},
            ]},
            {"role": "user", "content": [
                {"type": "text", "text": "Look"},
                {"type": "image_url", "image_url": {**IMAGE_URL, "detail": "high"}},
            ]},
        ],
    },
    {"type": "guardrail_result", "value": {"status": "processed", "passed": False}},
    {"type": "evaluation_result", "value": {
        "status": "error", "score": 0.5, "cost": {"currency": "USD", "amount": 0.1},
    }},
    {"type": "json", "value": {"nested": [1, {"deep": True}]}},
    {"type": "raw", "value": "<xml/>"},
    {"type": "list", "value": [{"type": "text", "value": "one"}]},
]  # fmt: skip


# @scenario A trace is read whatever its spans and evaluations hold
@pytest.mark.parametrize("value", INPUTS, ids=lambda value: value["type"])
def test_reads_a_trace_with_every_span_type_and_input(value: dict[str, Any]) -> None:
    trace = {
        "trace_id": "t",
        "project_id": "p",
        "metadata": {},
        "timestamps": {"started_at": 1, "inserted_at": 2, "updated_at": 3},
        "ascii_tree": "",
        "spans": [
            {
                **SPAN,
                "type": span_type,
                "input": value,
                "output": value,
                **({"contexts": []} if span_type == "rag" else {}),
            }
            for span_type in SPAN_TYPES
        ],
        "evaluations": [{**EVALUATION, "status": status} for status in EVALUATION_STATUSES],
    }

    parsed = get_api_trace_id.sync(client=client_answering(trace), id="t")

    assert isinstance(parsed, models.GetApiTraceIdResponse200)
    assert [span.type_ for span in parsed.spans] == SPAN_TYPES
    assert parsed.to_dict() == trace


# @scenario A field that takes a list of constants reads each of them
def test_lists_triggers_with_a_graph_alert() -> None:
    trigger = {
        "id": "trigger_1", "name": "Errors", "action": "SEND_EMAIL",
        "actionParams": {"members": ["a@example.com"]}, "report": None, "valueAlert": None,
        "filters": {}, "filterQuery": None, "query": None, "monitorId": None,
        "pausedWithEvaluation": False, "kind": "ALERT", "customGraphId": "graph_1",
        "notificationCadence": None, "traceDebounceMs": None, "templates": {}, "active": True,
        "message": None, "alertType": "WARNING", "createdAt": "2026-12-24T00:00:00Z",
        "updatedAt": "2026-12-24T00:00:00Z", "platformUrl": "https://example.com",
    }  # fmt: skip
    answer = [{**trigger, "graphAlert": {**ALERT, "timePeriod": n}} for n in TIME_PERIODS]

    parsed = get_api_triggers.sync(client=client_answering(answer))

    assert isinstance(parsed, list)
    assert [item.to_dict() for item in parsed] == answer
    alerts = [item.graph_alert for item in parsed]
    assert all(
        isinstance(alert, models.GetApiTriggersResponse200ItemGraphAlertType0) for alert in alerts
    )
    assert [getattr(alert, "time_period", None) for alert in alerts] == TIME_PERIODS


# @scenario A graph alert still reads as the dict it was
@pytest.mark.parametrize("period", TIME_PERIODS)
def test_reads_a_graph_alert_like_a_dict(period: int) -> None:
    payload = {**ALERT, "timePeriod": period}

    alert = models.GetApiTriggersResponse200ItemGraphAlertType0.from_dict(payload)

    assert alert.time_period == period
    assert alert["timePeriod"] == period
    assert alert.get("missing", "none") == "none"
    assert "operator" in alert and "missing" not in alert
    assert list(alert) == list(alert.to_dict())
    assert dict(alert) == {**alert} == dict(alert.items()) == payload
    assert len(alert) == 4
    assert list(alert.values()) == list(alert.to_dict().values())
    assert alert == payload and payload == alert
    assert alert == type(alert).from_dict(payload)
    assert alert != {**payload, "threshold": 6}
    assert alert != "errors"

# @scenario A graph alert still reads as the dict it was
def test_a_model_with_nothing_set_is_still_true() -> None:
    assert models.SpanInputOutputType2Value.from_dict({"status": "error"})
    assert models.SpanInputOutputType1ValueItem()


# @scenario A request with a constant is sent as written
@pytest.mark.parametrize("period", TIME_PERIODS)
def test_sends_a_trigger_as_written(period: Any) -> None:
    body = models.PostApiTriggersBodyType0(
        action="SEND_EMAIL",
        action_params=models.PostApiTriggersBodyType0ActionParams(members=["a@example.com"]),
        name="Errors",
        graph_alert=models.PostApiTriggersBodyType0GraphAlert(
            threshold=5,
            operator=models.PostApiTriggersBodyType0GraphAlertOperator.GT,
            time_period=period,
            series_name="errors",
        ),
    )

    assert post_api_triggers._get_kwargs(body=body)["json"] == {
        "action": "SEND_EMAIL",
        "actionParams": {"members": ["a@example.com"]},
        "name": "Errors",
        "graphAlert": {**ALERT, "timePeriod": period},
    }


# @scenario A request with a constant is sent as written
def test_sends_query_analytics_and_log_results_constants_as_written() -> None:
    query = models.PostApiV1QueryBody(sql=QUERY["sql"], granularity_seconds=3600)
    series = models.PostApiAnalyticsTimeseriesBody.from_dict(TIMESERIES)
    series.time_scale = "full"
    results = models.PostApiEvaluationsBatchLogResultsBody(
        run_id="run",
        evaluations=[
            models.PostApiEvaluationsBatchLogResultsBodyEvaluationsItem(
                evaluator="exact", index=0, status="error"
            )
        ],
        targets=[
            models.PostApiEvaluationsBatchLogResultsBodyTargetsType0Item(
                id="target", name="Target", type_="custom"
            )
        ],
    )

    assert post_api_v1_query._get_kwargs(body=query)["json"] == {
        **QUERY,
        "granularitySeconds": 3600,
    }
    assert post_api_analytics_timeseries._get_kwargs(body=series)["json"] == {
        **TIMESERIES,
        "timeScale": "full",
    }
    assert post_api_evaluations_batch_log_results._get_kwargs(body=results)["json"] == {
        "run_id": "run",
        "evaluations": [{**LOG_ITEM, "status": "error"}],
        "targets": [{**LOG_TARGET, "type": "custom"}],
    }


def generator_script() -> ModuleType:
    path = Path(__file__).parents[1] / "scripts" / "spec-for-python-generator.py"
    spec = importlib.util.spec_from_file_location("spec_for_python_generator", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TestTheGeneratedClientIsChecked:
    # @scenario Generating the client fails when a parser cannot do what its type says
    def test_finds_no_fault_in_the_client_shipped(self) -> None:
        root = Path(next(iter(generated.__path__)))

        assert generator_script().client_faults(root) == []

    # @scenario Generating the client fails when a parser cannot do what its type says
    def test_fails_on_a_parser_that_stops_at_the_first_constant(
        self, tmp_path: Path, capsys: pytest.CaptureFixture[str]
    ) -> None:
        (tmp_path / "models").mkdir()
        (tmp_path / "models" / "window.py").write_text(
            "def _parse_days(data):\n"
            "    if data != 1:\n"
            "        raise ValueError\n"
            "    return data\n"
            "    if data != 7:\n"
            "        raise ValueError\n"
            "    return data\n"
        )
        script = generator_script()

        assert script.check_client(tmp_path) == 1
        assert "models/window.py:5" in capsys.readouterr().err

    # @scenario Generating the client fails when there is no client to check
    @pytest.mark.parametrize("folder", [".", "missing"])
    def test_fails_when_there_is_no_client(
        self, folder: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
    ) -> None:
        assert generator_script().check_client(tmp_path / folder) == 1
        assert "no generated client" in capsys.readouterr().err

    # @scenario Generating the client fails when a parser cannot do what its type says
    def test_fails_on_an_import_that_was_not_generated(self, tmp_path: Path) -> None:
        (tmp_path / "models").mkdir()
        (tmp_path / "models" / "span.py").write_text(
            "def from_dict(data):\n    from ..models.dropped import Dropped\n    return Dropped\n"
        )

        faults = generator_script().client_faults(tmp_path)

        assert [fault.split(":")[0] for fault in faults] == ["models/span.py"]

    # @scenario Generating the client fails when a parser cannot do what its type says
    def test_gives_each_arm_of_a_union_component_the_name_it_had(self) -> None:
        arms = [{"type": "object"}, {"type": "string"}]
        schemas = {"Value": {"anyOf": arms}, "Other": {"type": "object"}}

        hoisted = generator_script().hoist_union_arms(schemas)

        assert json.dumps(hoisted) == json.dumps({
            "ValueType0": arms[0],
            "ValueType1": arms[1],
            "Value": {"anyOf": [
                {"$ref": "#/components/schemas/ValueType0"},
                {"$ref": "#/components/schemas/ValueType1"},
            ]},
            "Other": {"type": "object"},
        })  # fmt: skip
