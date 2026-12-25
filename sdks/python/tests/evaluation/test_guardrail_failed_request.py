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
