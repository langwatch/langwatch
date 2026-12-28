from contextlib import contextmanager
from dataclasses import dataclass

from langevals_core.litellm_patch import azure_api_version
from typing import List, Optional
from langevals_core.base_evaluator import (
    MAX_TOKENS_HARD_LIMIT,
    BaseEvaluator,
    EvaluationResult,
    EvaluatorSettings,
    Money,
    EvaluationResultSkipped,
    EvaluatorEntry,
)
from pydantic import Field
from ragas.llms import LangchainLLMWrapper
from langevals_ragas.lib.token_usage import get_token_usage_callback

from langevals_ragas.lib.model_to_langchain import (
    embeddings_model_to_langchain,
    model_to_langchain,
)

from ragas.llms import LangchainLLMWrapper
from pydantic import Field
from langevals_core.utils import calculate_total_tokens
from ragas.embeddings import LangchainEmbeddingsWrapper
from litellm.cost_calculator import cost_per_token

env_vars = []


class RagasSettings(EvaluatorSettings):
    model: str = Field(
        default="openai/gpt-6-luna",
        description="The model to use for evaluation.",
    )
    max_tokens: int = Field(
        default=2048,
        description="The maximum number of tokens allowed for evaluation, a too high number can be costly. Entries above this amount will be skipped.",
    )


class RagasResult(EvaluationResult):
    score: float = Field(default=0.0)


class _GenericEvaluatorEntry(EvaluatorEntry):
    input: Optional[str]
    output: Optional[str]
    contexts: Optional[List[str]]
    expected_output: Optional[str]


def prepare_llm(
    evaluator: BaseEvaluator,
    settings: RagasSettings = RagasSettings(),
    temperature: float = 0,
):
    gpt = model_to_langchain(
        settings.model,
        temperature=temperature,
        extra_call_kwargs=azure_api_version(settings.model, "2024-02-01"),
    )
    llm = LangchainLLMWrapper(langchain_llm=gpt)

    if hasattr(settings, "embeddings_model"):
        embeddings = embeddings_model_to_langchain(
            settings.embeddings_model,  # type: ignore
            extra_call_kwargs=azure_api_version(
                settings.embeddings_model, "2024-02-01"  # type: ignore
            ),
        )
        embeddings_wrapper = LangchainEmbeddingsWrapper(embeddings)
    else:
        embeddings_wrapper = None

    return llm, embeddings_wrapper


def clear_context(
    retrieved_contexts: Optional[List[str]] = None,
):
    return (
        [x for x in retrieved_contexts if x] if retrieved_contexts is not None else None
    )


def check_max_tokens(
    input: Optional[str] = None,
    output: Optional[str] = None,
    expected_output: Optional[str] = None,
    contexts: Optional[List[str]] = None,
    settings: RagasSettings = RagasSettings(),
):
    total_tokens = calculate_total_tokens(
        settings.model,
        _GenericEvaluatorEntry(
            input=input,
            output=output,
            expected_output=expected_output,
            contexts=contexts,
        ),
    )
    max_tokens = min(settings.max_tokens, MAX_TOKENS_HARD_LIMIT)
    if total_tokens > max_tokens:
        return EvaluationResultSkipped(
            details=f"Total tokens exceed the maximum of {max_tokens}: {total_tokens}"
        )
    return None


@dataclass
class CapturedCost:
    """The cost `capture_cost` reads after its block ran; None when the model has no price."""

    money: Optional[Money]


@contextmanager
def capture_cost(llm: LangchainLLMWrapper):
    with get_token_usage_callback() as cb:
        captured = CapturedCost(money=Money(amount=0, currency="USD"))
        yield captured

        model = llm.langchain_llm.model_name  # type: ignore
        try:
            prompt_cost, completion_cost = cost_per_token(
                model=model,
                prompt_tokens=cb.prompt_tokens,
                completion_tokens=cb.completion_tokens,
                cache_read_input_tokens=cb.cache_read_tokens,
                cache_creation_input_tokens=cb.cache_creation_tokens,
            )
            captured.money = Money(amount=prompt_cost + completion_cost, currency="USD")
        except Exception as e:
            if "This model isn't mapped yet" not in str(e):
                raise e
            # An unpriced model's cost is unknown, never 0.
            captured.money = None
