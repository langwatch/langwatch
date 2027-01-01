"""The judges that go through dspy must still reach the model through litellm.

dspy 3.5 sends requests with its own HTTP client unless told otherwise. That
client knows nothing of `langevals_core.litellm_patch`, so the request's own
credentials, the egress policy, the timeout and the usage record would all be
skipped. The stub sits at `litellm_patch.originals`, the unpatched entry point:
the evaluator, dspy and the patch pipeline above it are real, and a judge that
goes around litellm never reaches it.
"""

import time

import litellm
import pytest
from langevals_core import litellm_patch
from langevals_langevals.llm_answer_match import (
    LLMAnswerMatchEntry,
    LLMAnswerMatchEvaluator,
    LLMAnswerMatchSettings,
)
from langevals_langevals.llm_boolean import (
    CustomLLMBooleanEntry,
    CustomLLMBooleanEvaluator,
    CustomLLMBooleanSettings,
)
from langevals_langevals.llm_score import (
    CustomLLMScoreEntry,
    CustomLLMScoreEvaluator,
    CustomLLMScoreSettings,
)

ENV = {"OPENAI_API_KEY": "sentinel-openai-key"}


def answer_match_judge():
    return LLMAnswerMatchEvaluator(
        settings=LLMAnswerMatchSettings(model="openai/gpt-4o-mini"), env=ENV
    ), LLMAnswerMatchEntry(input="q", output="rock", expected_output="rock")


def boolean_judge():
    return CustomLLMBooleanEvaluator(
        settings=CustomLLMBooleanSettings(model="openai/atla-selene"), env=ENV
    ), CustomLLMBooleanEntry(input="q", output="a")


def score_judge():
    return CustomLLMScoreEvaluator(
        settings=CustomLLMScoreSettings(model="openai/atla-selene"), env=ENV
    ), CustomLLMScoreEntry(input="q", output="a")


@pytest.fixture
def provider(monkeypatch):
    """Scripts the model's answers and records every call litellm received."""
    import dspy

    litellm_patch.patch_litellm()
    monkeypatch.setattr(dspy.cache, "get", lambda *args, **kwargs: None)
    calls: list[dict] = []
    script: list = []

    def completion(*args, **kwargs):
        calls.append(kwargs)
        answer = script.pop(0) if len(script) > 1 else script[0]
        if isinstance(answer, Exception):
            raise answer
        return litellm.ModelResponse(
            model=kwargs["model"],
            choices=[
                {
                    "index": 0,
                    "finish_reason": "stop",
                    "message": {"role": "assistant", "content": answer},
                }
            ],
            usage={
                "prompt_tokens": 1000,
                "completion_tokens": 100,
                "total_tokens": 1100,
            },
        )

    monkeypatch.setitem(litellm_patch.originals, "completion", completion)
    return calls, script


def chat_answer(field: str, value: str) -> str:
    return (
        "[[ ## reasoning ## ]]\nbecause\n\n"
        f"[[ ## {field} ## ]]\n{value}\n\n[[ ## completed ## ]]"
    )


@pytest.mark.parametrize(
    ("judge", "field", "value", "score"),
    [
        pytest.param(answer_match_judge, "is_correct", "True", 1, id="answer_match"),
        pytest.param(boolean_judge, "passed", "True", 1, id="boolean"),
        pytest.param(score_judge, "final_score", "0.5", 0.5, id="score"),
    ],
)
def test_a_dspy_judge_calls_the_model_through_patched_litellm(
    provider, judge, field, value, score
):
    calls, script = provider
    script.append(chat_answer(field, value))
    evaluator, entry = judge()

    result = evaluator._evaluate_entry(entry)

    assert result.status == "processed", result
    assert result.score == score
    assert result.details == "because"
    assert [call["api_key"] for call in calls] == ["sentinel-openai-key"]
    # The prompt still asks for the format the scores were calibrated on.
    assert f"[[ ## {field} ## ]]" in calls[0]["messages"][0]["content"]
    [usage] = result.usage
    assert (usage.input_tokens, usage.output_tokens) == (1000, 100)


def test_the_answer_match_judge_still_reports_its_cost(provider):
    _, script = provider
    script.append(chat_answer("is_correct", "True"))
    evaluator, entry = answer_match_judge()

    result = evaluator._evaluate_entry(entry)

    assert result.cost.amount == pytest.approx(0.00021)


def test_a_provider_cannot_choose_how_long_the_worker_thread_sleeps(
    provider, monkeypatch
):
    calls, script = provider
    refusal = litellm.RateLimitError(
        message="slow down", model="gpt-4o-mini", llm_provider="openai"
    )
    refusal.retry_after = 86400
    script.append(refusal)
    waits: list[float] = []
    monkeypatch.setattr(time, "sleep", waits.append)
    evaluator, entry = answer_match_judge()

    with pytest.raises(Exception, match="slow down"):
        evaluator.evaluate(entry)

    assert len(calls) == 4
    assert len(waits) == 3
    assert max(waits) <= 10
