"""An LLM-based ragas evaluator reports an unpriced judge model's cost as unknown, never 0.

Spec: specs/evaluators/ragas-unpriced-cost.feature
"""

import types
from unittest import mock

from langevals_ragas.lib import common


class _Usage:
    prompt_tokens = 1200
    completion_tokens = 40


class _UsageCallback:
    def __enter__(self):
        return _Usage()

    def __exit__(self, *exc):
        return False


def _captured(model_name: str):
    llm = types.SimpleNamespace(
        langchain_llm=types.SimpleNamespace(model_name=model_name)
    )
    with mock.patch.object(common, "get_token_usage_callback", _UsageCallback):
        with common.capture_cost(llm) as cost:  # type: ignore[arg-type]
            pass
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
