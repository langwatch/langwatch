"""
Evaluators on a model name litellm has no entry for, such as one behind an
organization's own gateway. No network: the model answers are canned.

Spec: specs/evaluators/langevals-unlisted-model.feature
"""

import json

import litellm
import pytest
from litellm.types.utils import EmbeddingResponse

from langevals_core.base_evaluator import ConversationEntry
from langevals_core.token_budget import model_max_tokens
from langevals_langevals.competitor_llm import CompetitorLLMEntry, CompetitorLLMEvaluator, CompetitorLLMSettings
from langevals_langevals.competitor_llm_function_call import (
    CompetitorLLMFunctionCallEntry,
    CompetitorLLMFunctionCallEvaluator,
    CompetitorLLMFunctionCallSettings,
)
from langevals_langevals.off_topic import AllowedTopic, OffTopicEntry, OffTopicEvaluator, OffTopicSettings
from langevals_langevals.query_resolution import (
    QueryResolutionEntry,
    QueryResolutionEvaluator,
    QueryResolutionSettings,
)
from langevals_langevals.sentiment import SentimentEntry, SentimentEvaluator, SentimentSettings

MODEL = "openai/our-gateway-model"
MODEL_WITH_SLASH = "openai/meta-llama/Llama-3.1-8B-Instruct"

ANSWERS = {
    "identify_intent": {"intent": "refund", "confidence": 0.9},
    "query_resolution_evaluator": {"reasoning": "answered", "queries_total": 1, "queries_answered": 1},
    "competitor_check": {"reasoning": "none named", "competitor_mentioned": False, "confidence": 0.9},
}


@pytest.fixture(autouse=True)
def canned_model(monkeypatch):
    def completion(**kwargs):
        name = kwargs["tools"][0]["function"]["name"]
        call = {
            "id": "call_1",
            "type": "function",
            "function": {"name": name, "arguments": json.dumps(ANSWERS[name])},
        }
        return litellm.ModelResponse(
            model=kwargs["model"],
            choices=[
                {
                    "index": 0,
                    "finish_reason": "tool_calls",
                    "message": {"role": "assistant", "content": None, "tool_calls": [call]},
                }
            ],
            usage={"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
        )

    def embedding(**kwargs):
        return EmbeddingResponse(
            model=kwargs["model"],
            data=[{"object": "embedding", "index": 0, "embedding": [float(len(str(kwargs["input"]))), 1.0]}],
        )

    monkeypatch.setattr(litellm, "completion", completion)
    monkeypatch.setattr(litellm, "embedding", embedding)


def evaluations(model):
    return [
        pytest.param(
            OffTopicEvaluator(
                settings=OffTopicSettings(
                    model=model, allowed_topics=[AllowedTopic(topic="refund", description="Refund questions")]
                )
            ),
            OffTopicEntry(input="where is my refund"),
            id=f"off_topic-{model}",
        ),
        pytest.param(
            QueryResolutionEvaluator(settings=QueryResolutionSettings(model=model)),
            QueryResolutionEntry(conversation=[ConversationEntry(input="where is my refund", output="on its way")]),
            id=f"query_resolution-{model}",
        ),
        pytest.param(
            CompetitorLLMEvaluator(settings=CompetitorLLMSettings(model=model)),
            CompetitorLLMEntry(input="where is my refund", output="on its way"),
            id=f"competitor_llm-{model}",
        ),
        pytest.param(
            CompetitorLLMFunctionCallEvaluator(settings=CompetitorLLMFunctionCallSettings(model=model)),
            CompetitorLLMFunctionCallEntry(input="where is my refund", output="on its way"),
            id=f"competitor_llm_function_call-{model}",
        ),
        pytest.param(
            SentimentEvaluator(settings=SentimentSettings(embeddings_model=model)),
            SentimentEntry(input="where is my refund"),
            id=f"sentiment-{model}",
        ),
    ]


# @scenario "An evaluator runs on a model name litellm does not know"
@pytest.mark.parametrize("evaluator,entry", [*evaluations(MODEL), *evaluations(MODEL_WITH_SLASH)])
def test_runs_on_a_model_litellm_does_not_know(evaluator, entry):
    result = evaluator.evaluate(entry)

    assert result.status == "processed", getattr(result, "details", result)
    assert result.cost is None


def test_model_max_tokens_keeps_a_known_limit():
    assert model_max_tokens("openai/gpt-4o", default=1) > 1
    assert model_max_tokens(MODEL, default=1234) == 1234
