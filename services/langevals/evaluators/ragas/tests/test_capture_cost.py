"""An LLM-based ragas evaluator reports an unpriced judge model's cost as unknown, never 0.

Specs: specs/evaluators/ragas-unpriced-cost.feature,
specs/evaluators/langevals-cached-prompt-cost.feature
"""

import types

import pytest
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, LLMResult

from langevals_ragas.lib import common
from langevals_ragas.lib.token_usage import token_usage_callback_var


def _captured(model_name: str, input_tokens=1200, output_tokens=40, **cache):
    llm = types.SimpleNamespace(
        langchain_llm=types.SimpleNamespace(model_name=model_name)
    )
    message = AIMessage(
        content="hello",
        usage_metadata={
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "total_tokens": input_tokens + output_tokens,
            "input_token_details": cache,
        },
    )
    with common.capture_cost(llm) as cost:  # type: ignore[arg-type]
        handler = token_usage_callback_var.get()
        assert handler is not None
        handler.on_llm_end(LLMResult(generations=[[ChatGeneration(message=message)]]))
    return cost.money


# @scenario "A built-in evaluator judged on an unpriced model records no cost, not zero"
def test_an_unpriced_judge_model_has_no_cost():
    assert _captured("azure/acme-gpt4o-deployment") is None


# @scenario "A built-in evaluator judged on a priced model is priced from its tokens"
def test_a_priced_judge_model_is_priced_from_its_tokens():
    money = _captured("gpt-4.1-mini")
    assert money is not None
    assert money.currency == "USD"
    assert money.amount > 0


# @scenario "A built-in evaluator prices the cached part of its prompts at the cached rate"
@pytest.mark.parametrize(
    "model, cache, expected",
    [
        (
            "vertex_ai/gemini-2.5-flash",
            {"cache_read": 8000},
            (2000 * 0.30 + 8000 * 0.03 + 500 * 2.50) / 1e6,
        ),
        (
            "vertex_ai/claude-sonnet-4-5",
            {"cache_read": 8000, "cache_creation": 1000},
            (1000 * 3 + 8000 * 0.30 + 1000 * 3.75 + 500 * 15) / 1e6,
        ),
    ],
)
def test_the_cached_part_of_the_prompt_has_the_cached_rate(model, cache, expected):
    money = _captured(model, input_tokens=10000, output_tokens=500, **cache)
    assert money is not None
    assert money.amount == pytest.approx(expected)


# @scenario "A cached prompt on an OpenAI service tier keeps its cached rate"
@pytest.mark.parametrize("tier", ["priority", "flex"])
def test_the_cached_part_has_the_cached_rate_on_an_openai_service_tier(tier):
    money = _captured(
        "gpt-4.1-mini",
        input_tokens=10000,
        output_tokens=500,
        **{f"{tier}_cache_read": 8000, tier: 2000},
    )
    assert money is not None
    assert money.amount == pytest.approx((2000 * 0.40 + 8000 * 0.10 + 500 * 1.60) / 1e6)


# @scenario "A judge answer that states no cached count is priced in full"
def test_a_prompt_without_a_cached_count_is_priced_in_full():
    money = _captured("vertex_ai/gemini-2.5-flash", input_tokens=10000, output_tokens=500)
    assert money is not None
    assert money.amount == pytest.approx((10000 * 0.30 + 500 * 2.50) / 1e6)
