"""Unit tests for the retry policy in `BaseEvaluator._evaluate_entry`.

A deterministic provider or credential failure (a content-policy block, a bad
parameter, an authentication or permission refusal, or a missing model) must
not be retried: retrying only burns time and delays the clear error the caller
needs. A transient error (a 5xx, a rate limit) must still be retried.

The fake evaluator counts calls through a module-level list, so every
assertion is about how many attempts `_evaluate_entry` makes. No API keys and
no network.
"""

import httpx
import litellm
import pytest
from pydantic import Field
from tenacity import wait_none

from langevals_core import base_evaluator
from langevals_core.base_evaluator import (
    BaseEvaluator,
    EvaluationResult,
    EvaluatorEntry,
    LLMEvaluatorSettings,
    SingleEvaluationResult,
)
from langevals_core.litellm_patch import VertexServiceAccountKeyRequiredError


@pytest.fixture(autouse=True)
def no_backoff(monkeypatch):
    """Drop the wait between attempts.

    These tests assert on how many attempts happen, never on how long the
    evaluator waits in between. Keeping the real backoff would make the
    transient case sleep for seconds, and for a different number of seconds on
    every run, without proving anything more.
    """
    monkeypatch.setattr(
        base_evaluator, "wait_random_exponential", lambda **kwargs: wait_none()
    )


class CountingEntry(EvaluatorEntry):
    output: str = Field(default="")


class CountingSettings(LLMEvaluatorSettings):
    pass


class CountingResult(EvaluationResult):
    pass


def make_evaluator(exception: Exception, calls: list):
    class CountingEvaluator(
        BaseEvaluator[CountingEntry, CountingSettings, CountingResult]
    ):
        name = "Counting"
        category = "quality"
        env_vars = []
        is_guardrail = False

        def evaluate(self, entry: CountingEntry) -> SingleEvaluationResult:
            calls.append(1)
            raise exception

    return CountingEvaluator(settings=CountingSettings(model="azure/gpt-5.6-terra"))


def test_content_policy_violation_is_not_retried():
    calls: list = []
    evaluator = make_evaluator(
        litellm.ContentPolicyViolationError(
            message="filtered", model="azure/gpt-5.6-terra", llm_provider="azure"
        ),
        calls,
    )

    result = evaluator._evaluate_entry(CountingEntry(output="x"), retries=3)

    assert len(calls) == 1
    assert result.status == "error"
    assert result.error_type == "ContentPolicyViolationError"


def test_bad_request_is_not_retried():
    calls: list = []
    evaluator = make_evaluator(
        litellm.BadRequestError(
            message="bad param", model="azure/gpt-5.6-terra", llm_provider="azure"
        ),
        calls,
    )

    result = evaluator._evaluate_entry(CountingEntry(output="x"), retries=3)

    assert len(calls) == 1
    assert result.status == "error"


# @scenario "An invalid provider key is not retried"
def test_authentication_error_is_not_retried():
    calls: list = []
    evaluator = make_evaluator(
        litellm.AuthenticationError(
            message="invalid key", model="azure/gpt-5.6-terra", llm_provider="azure"
        ),
        calls,
    )

    result = evaluator._evaluate_entry(CountingEntry(output="x"), retries=3)

    assert len(calls) == 1
    assert result.status == "error"
    assert result.error_type == "AuthenticationError"


# @scenario "A forbidden provider call is not retried"
def test_permission_denied_error_is_not_retried():
    calls: list = []
    response = httpx.Response(
        403, request=httpx.Request("POST", "https://provider.example")
    )
    evaluator = make_evaluator(
        litellm.PermissionDeniedError(
            message="forbidden",
            model="azure/gpt-5.6-terra",
            llm_provider="azure",
            response=response,
        ),
        calls,
    )

    result = evaluator._evaluate_entry(CountingEntry(output="x"), retries=3)

    assert len(calls) == 1
    assert result.status == "error"
    assert result.error_type == "PermissionDeniedError"


# @scenario "A missing model is not retried"
def test_not_found_error_is_not_retried():
    calls: list = []
    evaluator = make_evaluator(
        litellm.NotFoundError(
            message="missing model", model="azure/gpt-5.6-terra", llm_provider="azure"
        ),
        calls,
    )

    result = evaluator._evaluate_entry(CountingEntry(output="x"), retries=3)

    assert len(calls) == 1
    assert result.status == "error"
    assert result.error_type == "NotFoundError"


# @scenario "A refused Vertex credential is answered without retrying"
def test_a_refused_vertex_credential_is_not_retried():
    calls: list = []
    evaluator = make_evaluator(VertexServiceAccountKeyRequiredError(), calls)

    result = evaluator._evaluate_entry(CountingEntry(output="x"), retries=3)

    assert len(calls) == 1
    assert result.status == "error"
    assert result.error_type == "VertexServiceAccountKeyRequiredError"


# @scenario "A transient provider failure is still retried"
def test_transient_error_is_still_retried():
    calls: list = []
    evaluator = make_evaluator(
        litellm.RateLimitError(
            message="slow down", model="azure/gpt-5.6-terra", llm_provider="azure"
        ),
        calls,
    )

    result = evaluator._evaluate_entry(CountingEntry(output="x"), retries=3)

    assert len(calls) == 3
    assert result.status == "error"
    assert result.error_type == "RateLimitError"
