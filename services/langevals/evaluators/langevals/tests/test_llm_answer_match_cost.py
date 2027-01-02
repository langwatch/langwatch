"""LLM Answer Match prices the cached part of its prompt at the cached rate.

Spec: specs/evaluators/langevals-cached-prompt-cost.feature
"""

from unittest import mock

import pytest
from litellm.types.utils import ModelResponse, Usage

from langevals_langevals import llm_answer_match
from langevals_langevals.llm_answer_match import (
    LLMAnswerMatchEntry,
    LLMAnswerMatchEvaluator,
    LLMAnswerMatchSettings,
)

ANSWER = """[[ ## reasoning ## ]]
Same answer.

[[ ## is_correct ## ]]
True

[[ ## completed ## ]]"""


def _cost(model: str, usage: Usage, **answer_fields) -> float:
    answer = ModelResponse(
        **answer_fields,
        model=model,
        choices=[{"message": {"role": "assistant", "content": ANSWER}, "finish_reason": "stop"}],
        usage=usage,
    )
    lm = llm_answer_match.model_to_dspy_lm(model)
    lm.cache = False
    with (
        mock.patch("litellm.completion", return_value=answer),
        mock.patch.object(llm_answer_match, "model_to_dspy_lm", return_value=lm),
    ):
        result = LLMAnswerMatchEvaluator(settings=LLMAnswerMatchSettings(model=model)).evaluate(
            LLMAnswerMatchEntry(input="What is the capital of France?", output="Paris", expected_output="Paris")
        )
    assert result.status == "processed"
    assert result.cost is not None
    return result.cost.amount


# @scenario "A built-in evaluator prices the cached part of its prompts at the cached rate"
@pytest.mark.parametrize(
    "model, usage, expected",
    [
        (
            "vertex_ai/gemini-2.5-flash",
            {"prompt_tokens_details": {"cached_tokens": 8000}},
            (2000 * 0.30 + 8000 * 0.03 + 500 * 2.50) / 1e6,
        ),
        (
            "vertex_ai/claude-sonnet-4-5",
            {"cache_read_input_tokens": 8000, "cache_creation_input_tokens": 1000},
            (1000 * 3 + 8000 * 0.30 + 1000 * 3.75 + 500 * 15) / 1e6,
        ),
    ],
)
def test_the_cached_part_of_the_prompt_has_the_cached_rate(model, usage, expected):
    counts = {"prompt_tokens": 10000, "completion_tokens": 500, "total_tokens": 10500}
    cost = _cost(model, Usage(**counts, **usage))
    uncached = _cost(model, Usage(**counts))

    assert cost == pytest.approx(expected)
    assert cost < uncached


# @scenario "A cached prompt on an OpenAI service tier keeps its cached rate"
@pytest.mark.parametrize("tier", ["priority", "flex"])
def test_the_cached_part_has_the_cached_rate_on_an_openai_service_tier(tier):
    usage = Usage(
        prompt_tokens=10000,
        completion_tokens=500,
        total_tokens=10500,
        prompt_tokens_details={"cached_tokens": 8000},
    )
    cost = _cost("openai/gpt-4.1-mini", usage, service_tier=tier)

    assert cost == pytest.approx((2000 * 0.40 + 8000 * 0.10 + 500 * 1.60) / 1e6)
