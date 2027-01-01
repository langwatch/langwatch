"""Which failed evaluate answers the Python SDK sends again."""

import httpx
import pytest
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_none

from langwatch import evaluation

_TIMEOUT_BODY = {
    "error": "The evaluator did not finish in time",
    "code": "evaluation_response_timeout",
    "retryable": False,
}


def _answering(
    monkeypatch: pytest.MonkeyPatch, status: int, body: object
) -> list[httpx.Request]:
    sent: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(status, json=body, request=request)

    transport = httpx.MockTransport(answer)
    monkeypatch.setattr(
        evaluation, "create_client", lambda **_: httpx.Client(transport=transport)
    )
    monkeypatch.setattr(
        evaluation,
        "create_async_client",
        lambda **_: httpx.AsyncClient(transport=transport),
    )
    # The same retry rule, without its seconds of backoff.
    monkeypatch.setattr(
        evaluation,
        "_retry_evaluator_call",
        retry(
            retry=retry_if_exception(evaluation._is_transient_evaluator_error),
            stop=stop_after_attempt(3),
            wait=wait_none(),
            reraise=True,
        ),
    )
    return sent


def _evaluate() -> evaluation.EvaluationResultModel:
    return evaluation.evaluate("langevals/exact_match", data={"input": "q"})


# @scenario "The Python SDK does not send again an answer marked not retryable"
def test_a_504_marked_not_retryable_is_sent_once(monkeypatch: pytest.MonkeyPatch):
    sent = _answering(monkeypatch, 504, _TIMEOUT_BODY)

    result = _evaluate()

    assert len(sent) == 1
    assert result.status == "error"


# @scenario "The Python SDK does not send again an answer marked not retryable"
@pytest.mark.asyncio
async def test_async_a_504_marked_not_retryable_is_sent_once(
    monkeypatch: pytest.MonkeyPatch,
):
    sent = _answering(monkeypatch, 504, _TIMEOUT_BODY)

    await evaluation.async_evaluate("langevals/exact_match", data={"input": "q"})

    assert len(sent) == 1


# @scenario "The Python SDK does not send again an answer marked not retryable"
@pytest.mark.parametrize(
    "status, body",
    [
        (504, {"error": "Gateway timeout"}),
        (524, "a timeout page from the edge proxy"),
        (503, {"error": "Busy", "code": "service_unavailable", "retryable": True}),
        (502, "Bad gateway"),
    ],
)
def test_other_transient_answers_are_still_sent_again(
    monkeypatch: pytest.MonkeyPatch, status: int, body: object
):
    sent = _answering(monkeypatch, status, body)

    _evaluate()

    assert len(sent) == 3
