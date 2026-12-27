"""What a guardrail answers when its request to the evaluate API fails."""

import httpx
import pytest

from langwatch import evaluation


def _refuse(request: httpx.Request) -> httpx.Response:
    # A 500 is not retried, so the failure surfaces on the first call.
    return httpx.Response(500, json={"error": "Internal error"}, request=request)


@pytest.fixture(autouse=True)
def failing_api(monkeypatch: pytest.MonkeyPatch) -> None:
    transport = httpx.MockTransport(_refuse)
    monkeypatch.setattr(
        evaluation, "create_client", lambda **_: httpx.Client(transport=transport)
    )
    monkeypatch.setattr(
        evaluation,
        "create_async_client",
        lambda **_: httpx.AsyncClient(transport=transport),
    )


# @scenario "A PII guardrail whose request fails does not pass in the Python SDK"
def test_pii_guardrail_does_not_pass():
    result = evaluation.evaluate(
        "presidio/pii_detection", data={"input": "call Ana"}, as_guardrail=True
    )

    assert result.status == "error"
    assert result.passed is False


# @scenario "A PII guardrail whose request fails does not pass in the Python SDK"
@pytest.mark.asyncio
async def test_async_pii_guardrail_does_not_pass():
    result = await evaluation.async_evaluate(
        "presidio/pii_detection", data={"input": "call Ana"}, as_guardrail=True
    )

    assert result.status == "error"
    assert result.passed is False


# @scenario "Another guardrail whose request fails still passes in the Python SDK"
def test_other_guardrail_still_passes():
    result = evaluation.evaluate(
        "langevals/exact_match", data={"input": "q"}, as_guardrail=True
    )

    assert result.status == "error"
    assert result.passed is True


def test_pii_evaluation_outside_guardrail_mode_has_no_verdict():
    result = evaluation.evaluate("presidio/pii_detection", data={"input": "call Ana"})

    assert result.status == "error"
    assert result.passed is None


# @scenario "A guardrail whose request timed out does not pass in the Python SDK"
@pytest.mark.parametrize("fault", ["gateway_timeout", "read_timeout"])
def test_timed_out_guardrail_does_not_pass(
    monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    def _time_out(request: httpx.Request) -> httpx.Response:
        if fault == "read_timeout":
            raise httpx.ReadTimeout("no answer", request=request)
        return httpx.Response(504, json={"error": "timed out"}, request=request)

    transport = httpx.MockTransport(_time_out)
    monkeypatch.setattr(
        evaluation, "create_client", lambda **_: httpx.Client(transport=transport)
    )
    monkeypatch.setattr("tenacity.nap.time.sleep", lambda _: None)

    result = evaluation.evaluate(
        "langevals/exact_match", data={"input": "q"}, as_guardrail=True
    )

    assert result.status == "error"
    assert result.passed is False


# @scenario "A guardrail whose request timed out does not pass in the Python SDK"
@pytest.mark.parametrize("fault", ["gateway_timeout", "read_timeout"])
@pytest.mark.asyncio
async def test_guardrail_that_timed_out_before_another_failure_does_not_pass(
    monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    def _failing_api() -> httpx.MockTransport:
        attempts = 0

        def _answer(request: httpx.Request) -> httpx.Response:
            nonlocal attempts
            attempts += 1
            if attempts > 1:
                return httpx.Response(503, json={"error": "down"}, request=request)
            if fault == "read_timeout":
                raise httpx.ReadTimeout("no answer", request=request)
            return httpx.Response(504, json={"error": "timed out"}, request=request)

        return httpx.MockTransport(_answer)

    async def _no_sleep(_: float) -> None:
        return None

    monkeypatch.setattr(
        evaluation, "create_client", lambda **_: httpx.Client(transport=sync_api)
    )
    monkeypatch.setattr(
        evaluation,
        "create_async_client",
        lambda **_: httpx.AsyncClient(transport=async_api),
    )
    monkeypatch.setattr("tenacity.nap.time.sleep", lambda _: None)
    monkeypatch.setattr("asyncio.sleep", _no_sleep)
    sync_api, async_api = _failing_api(), _failing_api()

    call = {"data": {"input": "q"}, "as_guardrail": True}
    results = [
        evaluation.evaluate("langevals/exact_match", **call),
        await evaluation.async_evaluate("langevals/exact_match", **call),
    ]

    assert [(result.status, result.passed) for result in results] == [
        ("error", False),
        ("error", False),
    ]


# @scenario "A guardrail whose request timed out does not pass in the Python SDK"
@pytest.mark.parametrize("fault", ["gateway_timeout", "read_timeout"])
@pytest.mark.parametrize(
    ("retried", "passed"),
    [
        ({"status": "error", "details": "judge down", "passed": True}, False),
        ({"status": "processed", "passed": True}, True),
    ],
    ids=["retry_errored", "retry_judged"],
)
@pytest.mark.asyncio
async def test_guardrail_answered_after_a_timeout_passes_only_when_judged(
    monkeypatch: pytest.MonkeyPatch, fault: str, retried: dict, passed: bool
) -> None:
    def _api() -> httpx.MockTransport:
        attempts = 0

        def _answer(request: httpx.Request) -> httpx.Response:
            nonlocal attempts
            attempts += 1
            if attempts > 1:
                return httpx.Response(200, json=retried, request=request)
            if fault == "read_timeout":
                raise httpx.ReadTimeout("no answer", request=request)
            return httpx.Response(504, json={"error": "timed out"}, request=request)

        return httpx.MockTransport(_answer)

    async def _no_sleep(_: float) -> None:
        return None

    sync_api, async_api = _api(), _api()
    monkeypatch.setattr(
        evaluation, "create_client", lambda **_: httpx.Client(transport=sync_api)
    )
    monkeypatch.setattr(
        evaluation,
        "create_async_client",
        lambda **_: httpx.AsyncClient(transport=async_api),
    )
    monkeypatch.setattr("tenacity.nap.time.sleep", lambda _: None)
    monkeypatch.setattr("asyncio.sleep", _no_sleep)

    call = {"data": {"input": "q"}, "as_guardrail": True}
    results = [
        evaluation.evaluate("langevals/exact_match", **call),
        await evaluation.async_evaluate("langevals/exact_match", **call),
    ]

    assert [(result.status, result.passed) for result in results] == [
        (retried["status"], passed),
        (retried["status"], passed),
    ]
