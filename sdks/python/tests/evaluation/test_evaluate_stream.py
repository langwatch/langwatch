"""evaluate() asks for the event stream, so a slow judge outlives an edge
proxy's idle cutoff, and still reads a plain JSON answer from an older server."""

import json
from typing import Callable, List
from unittest.mock import MagicMock, patch

import httpx

from langwatch.evaluation import async_evaluate, evaluate
from langwatch.utils.evaluate_stream import settled_evaluate_response

ENDPOINT = "https://api.langwatch.test"


def _stream(status: int, body: object) -> bytes:
    data = json.dumps({"status": status, "body": body})
    return f": keep-alive\n\n: keep-alive\n\nevent: result\ndata: {data}\n\n".encode()


def _handler(responses: List[httpx.Response], seen: List[httpx.Request]):
    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return responses.pop(0)

    return handle


def _patched(handler: Callable[[httpx.Request], httpx.Response]):
    span = MagicMock()
    span.__enter__ = MagicMock(return_value=span)
    span.__exit__ = MagicMock(return_value=False)
    transport = httpx.MockTransport(handler)
    return [
        patch("langwatch.evaluation.get_endpoint", return_value=ENDPOINT),
        patch("langwatch.evaluation.get_api_key", return_value="test-key"),
        patch("langwatch.evaluation.get_instance", return_value=None),
        patch("langwatch.evaluation.langwatch.span", return_value=span),
        patch(
            "langwatch.evaluation.create_client",
            side_effect=lambda **_: httpx.Client(transport=transport),
        ),
        patch(
            "langwatch.evaluation.create_async_client",
            side_effect=lambda **_: httpx.AsyncClient(transport=transport),
        ),
    ]


def _run(handler, call):
    patches = _patched(handler)
    for one in patches:
        one.start()
    try:
        return call()
    finally:
        for one in reversed(patches):
            one.stop()


def _stream_response(status: int, body: object) -> httpx.Response:
    return httpx.Response(
        200, content=_stream(status, body), headers={"content-type": "text/event-stream"}
    )


class TestEvaluateOverTheEventStream:
    def test_asks_for_the_event_stream_and_reads_its_result(self):
        seen: List[httpx.Request] = []
        responses = [_stream_response(200, {"status": "processed", "passed": True, "score": 1})]

        result = _run(
            _handler(responses, seen),
            lambda: evaluate("langevals/llm_boolean", data={"input": "q", "output": "a"}),
        )

        assert "text/event-stream" in seen[0].headers["accept"]
        assert result.status == "processed"
        assert result.passed is True

    def test_reads_a_plain_json_answer_from_an_older_server(self):
        seen: List[httpx.Request] = []
        responses = [httpx.Response(200, json={"status": "processed", "score": 0.5})]

        result = _run(
            _handler(responses, seen),
            lambda: evaluate("langevals/llm_boolean", data={"input": "q", "output": "a"}),
        )

        assert result.status == "processed"
        assert result.score == 0.5

    # @scenario "The Python SDK does not repeat an evaluation marked non-retryable"
    def test_does_not_repeat_a_judge_that_is_still_running(self):
        seen: list[httpx.Request] = []
        body = {"code": "evaluation_response_timeout", "retryable": False}
        responses = [httpx.Response(504, json=body)]

        with patch("tenacity.nap.time.sleep"):
            result = _run(
                _handler(responses, seen),
                lambda: evaluate("langevals/llm_boolean", data={"input": "q"}, as_guardrail=True),
            )

        assert len(seen) == 1
        assert result.status == "error"
        assert "504 evaluation_response_timeout" in result.details

    # @scenario "The Python SDK does not repeat an evaluation marked non-retryable"
    def test_async_evaluate_honors_a_non_retryable_stream_result(self):
        import asyncio

        seen: list[httpx.Request] = []
        responses = [_stream_response(504, {"error": "still running", "retryable": False})]

        result = _run(
            _handler(responses, seen),
            lambda: asyncio.run(async_evaluate("langevals/llm_boolean", data={"input": "q"})),
        )

        assert len(seen) == 1
        assert result.status == "error"
        assert "still running" in result.details

    # @scenario "The Python SDK retries a gateway timeout without a retry hint"
    def test_retries_a_gateway_timeout_without_json(self):
        seen: list[httpx.Request] = []
        responses = [
            httpx.Response(504, html="<h1>Gateway Timeout</h1>"),
            httpx.Response(200, json={"status": "processed", "score": 0.5}),
        ]

        with patch("tenacity.nap.time.sleep"):
            result = _run(
                _handler(responses, seen),
                lambda: evaluate("langevals/llm_boolean", data={"input": "q"}),
            )

        assert len(seen) == 2
        assert result.score == 0.5

    def test_sends_again_when_a_deploy_cut_the_call(self):
        seen: List[httpx.Request] = []
        responses = [
            _stream_response(
                499, {"error": "stopped", "kind": "evaluation_request_aborted", "retryable": True}
            ),
            _stream_response(200, {"status": "processed", "passed": True}),
        ]

        with patch("tenacity.nap.time.sleep"):
            result = _run(
                _handler(responses, seen),
                lambda: evaluate("langevals/llm_boolean", data={"input": "q", "output": "a"}),
            )

        assert len(seen) == 2
        assert result.status == "processed"

    def test_async_evaluate_reads_the_stream_too(self):
        import asyncio

        seen: List[httpx.Request] = []
        responses = [_stream_response(200, {"status": "skipped", "details": "nothing to judge"})]

        result = _run(
            _handler(responses, seen),
            lambda: asyncio.run(
                async_evaluate("langevals/llm_boolean", data={"input": "q", "output": "a"})
            ),
        )

        assert "text/event-stream" in seen[0].headers["accept"]
        assert result.status == "skipped"


class TestSettledEvaluateResponse:
    def test_a_stream_that_ends_without_a_result_reads_as_a_retryable_502(self):
        request = httpx.Request("POST", f"{ENDPOINT}/api/v1/evaluations/x/evaluate")
        cut = httpx.Response(
            200,
            content=b": keep-alive\n\n",
            headers={"content-type": "text/event-stream"},
            request=request,
        )

        settled = settled_evaluate_response(cut)

        assert settled.status_code == 502
        assert settled.json()["retryable"] is True

    def test_carries_the_inner_status_of_a_refusal(self):
        request = httpx.Request("POST", f"{ENDPOINT}/api/v1/evaluations/x/evaluate")
        refused = httpx.Response(
            200,
            content=_stream(400, {"error": "Invalid settings"}),
            headers={"content-type": "text/event-stream; charset=utf-8"},
            request=request,
        )

        settled = settled_evaluate_response(refused)

        assert settled.status_code == 400
        assert settled.json() == {"error": "Invalid settings"}

    def test_a_result_cut_mid_json_reads_as_a_retryable_502(self):
        request = httpx.Request("POST", f"{ENDPOINT}/api/v1/evaluations/x/evaluate")
        cut = httpx.Response(
            200,
            content=b'event: result\ndata: {"status":200,"body":',
            headers={"content-type": "text/event-stream"},
            request=request,
        )

        assert settled_evaluate_response(cut).status_code == 502

    def test_keeps_unicode_line_separators_inside_the_result(self):
        request = httpx.Request("POST", f"{ENDPOINT}/api/v1/evaluations/x/evaluate")
        details = "first second\u0085third"
        data = json.dumps(
            {"status": 200, "body": {"status": "processed", "details": details}},
            ensure_ascii=False,
        )
        streamed = httpx.Response(
            200,
            content=f"event: result\ndata: {data}\n\n".encode(),
            headers={"content-type": "text/event-stream"},
            request=request,
        )

        assert settled_evaluate_response(streamed).json()["details"] == details


class TestEvaluateRetriesACutRead:
    def test_sends_again_when_the_body_read_was_cut(self):
        seen: List[httpx.Request] = []

        def handle(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            if len(seen) == 1:
                raise httpx.RemoteProtocolError("peer closed connection", request=request)
            return _stream_response(200, {"status": "processed", "passed": True})

        with patch("tenacity.nap.time.sleep"):
            result = _run(
                handle,
                lambda: evaluate("langevals/llm_boolean", data={"input": "q", "output": "a"}),
            )

        assert len(seen) == 2
        assert result.status == "processed"


class TestBatchEvaluationResendsACutCall:
    def test_resends_a_call_a_deploy_cut(self):
        import asyncio

        from langwatch.batch_evaluation import DatasetEntry, run_evaluation

        responses = [
            _stream_response(499, {"error": "stopped", "retryable": True}),
            _stream_response(200, {"status": "processed", "passed": True, "score": 1}),
        ]
        transport = httpx.MockTransport(lambda _request: responses.pop(0))

        with patch(
            "langwatch.batch_evaluation.create_async_client",
            side_effect=lambda **_: httpx.AsyncClient(transport=transport),
        ), patch("langwatch.batch_evaluation.langwatch.get_endpoint", return_value=ENDPOINT):
            _, result = asyncio.run(
                run_evaluation(DatasetEntry(input="q"), "langevals/exact_match")
            )

        assert result.status == "processed"
        assert responses == []
