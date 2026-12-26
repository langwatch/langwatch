"""What a guardrail sends for a thread, and which failed answers it keeps."""

import json
from typing import Any, Dict, List

import httpx
import pytest

from langwatch import evaluation


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch) -> Dict[str, Any]:
    state: Dict[str, Any] = {"status": 200, "body": {}, "sent": []}
    sent: List[Dict[str, Any]] = state["sent"]

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(state["status"], json=state["body"], request=request)

    transport = httpx.MockTransport(answer)
    monkeypatch.setattr(
        evaluation, "create_client", lambda **_: httpx.Client(transport=transport)
    )
    monkeypatch.setattr(
        evaluation,
        "create_async_client",
        lambda **_: httpx.AsyncClient(transport=transport),
    )
    return state


# @scenario "The Python SDK sends the thread of a guardrail call"
@pytest.mark.asyncio
async def test_sends_the_thread(api: Dict[str, Any]):
    api["body"] = {"status": "processed", "passed": True}

    evaluation.evaluate("evaluators/polite", data={}, as_guardrail=True, thread_id="th_1")
    await evaluation.async_evaluate(
        "evaluators/polite", data={}, as_guardrail=True, thread_id="th_2"
    )
    evaluation.evaluate("evaluators/polite", data={}, as_guardrail=True)

    assert [body.get("thread_id") for body in api["sent"]] == ["th_1", "th_2", None]
    assert "thread_id" not in api["sent"][2]


# @scenario "The Python SDK keeps an answer that did not pass"
def test_keeps_a_failed_answer_that_did_not_pass(api: Dict[str, Any]):
    api["status"] = 500
    api["body"] = {"status": "error", "passed": False}

    result = evaluation.evaluate("evaluators/polite", data={"input": "q"}, as_guardrail=True)

    assert result.status == "error"
    assert result.passed is False


# @scenario "The Python SDK keeps an answer that did not pass"
@pytest.mark.asyncio
async def test_keeps_a_refusal_when_the_retries_cannot_connect(monkeypatch: pytest.MonkeyPatch):
    calls: List[int] = []

    def answer(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) % 3 == 1:
            return httpx.Response(499, json={"error": "stopped", "passed": False}, request=request)
        raise httpx.ConnectError("refused", request=request)

    async def no_wait(*_: Any) -> None:
        return None

    transport = httpx.MockTransport(answer)
    monkeypatch.setattr(evaluation, "create_client", lambda **_: httpx.Client(transport=transport))
    monkeypatch.setattr(
        evaluation, "create_async_client", lambda **_: httpx.AsyncClient(transport=transport)
    )
    monkeypatch.setattr("tenacity.nap.time.sleep", lambda *_: None)
    monkeypatch.setattr("asyncio.sleep", no_wait)

    result = evaluation.evaluate("evaluators/polite", data={"input": "q"}, as_guardrail=True)
    later = await evaluation.async_evaluate(
        "evaluators/polite", data={"input": "q"}, as_guardrail=True
    )

    assert len(calls) == 6
    assert (result.status, result.passed) == ("error", False)
    assert (later.status, later.passed) == ("error", False)


# @scenario "The Python SDK does not pass a thread the key may not read"
def test_does_not_pass_a_thread_the_key_may_not_read(api: Dict[str, Any]):
    api["status"] = 403
    api["body"] = {"error": "forbidden"}

    refused = evaluation.evaluate("evaluators/polite", data={}, as_guardrail=True, thread_id="th")
    without_thread = evaluation.evaluate("evaluators/polite", data={}, as_guardrail=True)

    assert (refused.status, refused.passed) == ("error", False)
    assert without_thread.passed is True
