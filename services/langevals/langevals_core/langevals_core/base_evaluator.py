from dataclasses import dataclass
import os
from abc import ABC
import traceback
from typing import (
    Callable,
    ClassVar,
    Generic,
    List,
    Literal,
    Optional,
    TypeVar,
    Union,
    get_type_hints,
)

from pydantic import BaseModel, ConfigDict, Field
from tenacity import (
    Retrying,
    RetryCallState,
    retry_if_exception,
    wait_random_exponential,
)
from tqdm.auto import tqdm as tqdm_auto
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from langevals_core.egress import EgressDestinationRefusedError
from langevals_core.litellm_patch import (
    RequestEndpointWithoutKeyError,
    VertexServiceAccountKeyRequiredError,
    patch_litellm_on_import,
)
from langevals_core.on_import import imported
from langevals_core.request_env import bind_request_env, request_env
from langevals_core.usage_ledger import ModelUsage, collect_usage

import time
import warnings
from tqdm import tqdm

with warnings.catch_warnings():
    warnings.simplefilter("ignore")
    from tqdm.notebook import tqdm as tqdm_notebook
from functools import partialmethod

patch_litellm_on_import()

EvalCategories = Literal[
    "quality", "rag", "safety", "policy", "other", "custom", "similarity"
]


class EvaluatorSettings(BaseModel):
    pass


TSettings = TypeVar("TSettings", bound=EvaluatorSettings)

DEFAULT_MAX_TOKENS = 128_000
MAX_TOKENS_HARD_LIMIT = 1_048_576


class LLMEvaluatorSettings(EvaluatorSettings):
    model: str = Field(
        default="openai/gpt-6-luna",
        description="The model to use for evaluation",
    )
    max_tokens: Optional[int] = Field(
        default=None,
        description="Max tokens allowed for evaluation; unset reads as 128000",
    )


class ConversationEntry(BaseModel):
    input: str = Field(default="")
    output: str = Field(default="")


class EvaluatorEntry(BaseModel):
    """
    Entry datapoint for an evaluator, it should contain all the necessary information for the evaluator to run.

    Available fields are:

    input: The user or LLM input given to the model
    output: The LLM generated output
    contexts: A list of strings of the contexts that were considered when generating the LLM response
    expected_output: The ground truth of what the LLM should have generated, for comparison with the actual generated output
    """

    model_config = ConfigDict(extra="ignore")

    def __init_subclass__(cls, allow_extra: bool = False, **kwargs):
        super().__init_subclass__(**kwargs)  # Always call super()!

        required_fields_types = {
            "conversation": [ConversationEntry, Optional[ConversationEntry]],
            "input": [str, Optional[str]],
            "output": [str, Optional[str]],
            "contexts": [
                List[str],
                list[str],
                Optional[List[str]],
                Optional[list[str]],
            ],
            "expected_output": [str, Optional[str]],
            "expected_contexts": [
                List[str],
                list[str],
                Optional[List[str]],
                Optional[list[str]],
            ],
        }

        subclass_fields_types = get_type_hints(cls)

        # `allow_extra=True` opts a subclass out of the strict whitelist
        # below. Use only for evaluators whose shape genuinely doesn't fit
        # the single-output contract (e.g. pairwise / n-way compare).
        if not allow_extra:
            extra_fields = (
                subclass_fields_types.keys() - required_fields_types.keys()
            )
            if extra_fields:
                raise TypeError(
                    f"Extra fields not allowed in {cls.__name__}: {extra_fields}, only {list(required_fields_types.keys())} are allowed. This is meant to keep a standard interface accross all evaluators, other settings should go into the evaluator TSettings type instead. If this evaluator genuinely needs a different shape (e.g. multi-candidate), pass `allow_extra=True` on the class definition."
                )

        for field, expected_types in required_fields_types.items():
            if (
                field in subclass_fields_types
                and subclass_fields_types[field] not in expected_types
                and field != "conversation"
            ):
                raise TypeError(
                    f"Field '{field}' in {cls.__name__} must be of type {expected_types}, got {subclass_fields_types[field].__name__}"
                )


TEntry = TypeVar("TEntry", bound=EvaluatorEntry)


class Money(BaseModel):
    currency: str
    amount: float


class EvaluationResult(BaseModel):
    """
    Evaluation result for a single entry that was successfully processed.
    Score represents different things depending on the evaluator, it can be a percentage, a probability, a distance, etc.
    Passed is a boolean that represents if the entry passed the evaluation or not, it can be None if the evaluator does not have a concept of passing or failing.
    Details is an optional string that can be used to provide additional information about the evaluation result.
    """

    status: Literal["processed"] = "processed"
    score: Optional[float] = None
    passed: Optional[bool] = None
    label: Optional[str] = None
    details: Optional[str] = Field(
        default=None, description="Short human-readable description of the result"
    )
    cost: Optional[Money] = None
    usage: Optional[List[ModelUsage]] = Field(
        default=None,
        description="Provider usage of the model calls this entry made, summed per model, for the spend ledger",
    )


class EvaluationResultSkipped(BaseModel):
    """
    Evaluation result marking an entry that was skipped with an optional details explanation.

    An entry can be skipped after the evaluator has already paid for model
    calls: an evaluator that cross-checks its own answer and finds the two
    disagree has no result to report, but the calls were still billed. `cost`
    carries that spend so it is accounted for rather than lost.
    """

    status: Literal["skipped"] = "skipped"
    details: Optional[str] = None
    cost: Optional[Money] = None
    usage: Optional[List[ModelUsage]] = Field(
        default=None,
        description="Provider usage of the model calls this entry made, summed per model, for the spend ledger",
    )


class EvaluationResultError(BaseModel):
    """
    Evaluation result marking an entry that failed to be processed due to an error.
    """

    status: Literal["error"] = "error"
    error_type: str = Field(description="The type of the exception")
    details: str = Field(description="Error message")
    traceback: List[str] = Field(description="Traceback information for debugging")
    usage: Optional[List[ModelUsage]] = Field(
        default=None,
        description="Provider usage of the model calls this entry made, summed per model, for the spend ledger",
    )


# The retry shape one entry spends on its model call.
#
# A caller that has to size a deadline around the retryer reads these rather
# than restating them: `evaluate_batch` dials a failing provider
# DEFAULT_RETRIES times and waits up to RETRY_MAX_WAIT_SECONDS between the
# attempts, so the wall time of one entry is bounded by
# `attempts * per_call_timeout + (attempts - 1) * RETRY_MAX_WAIT_SECONDS`.
DEFAULT_RETRIES = 3
RETRY_MIN_WAIT_SECONDS = 4
RETRY_MAX_WAIT_SECONDS = 10
# A failure this quick (a 429, a refused connection) costs almost none of the
# deadline, so it earns one more attempt even when the budget bought only one.
FAST_FAILURE_SECONDS = 10
# Only a transient provider error earns that extra attempt: a second judge call
# is billed, and an auth, not-found or answer-parsing failure fails the same way.
# litellm loads only for evaluators that call it, and only then can it raise.
def is_transient_provider_error(failure: Optional[BaseException]) -> bool:
    litellm = imported("litellm")
    if litellm is None or isinstance(failure, litellm.Timeout):
        return False
    transient = (
        litellm.RateLimitError,
        litellm.InternalServerError,
        litellm.ServiceUnavailableError,
        litellm.APIConnectionError,
    )
    return isinstance(failure, transient)


# Deterministic 4xx provider errors will fail identically on every retry:
# bad request (400), invalid/revoked key (401), permission denied (403), or
# missing model/resource (404). A refused destination or credential is
# refused again on every attempt.
def never_retried(failure: BaseException) -> bool:
    litellm = imported("litellm")
    if litellm is not None:
        deterministic = (
            litellm.BadRequestError,
            litellm.AuthenticationError,
            litellm.PermissionDeniedError,
            litellm.NotFoundError,
        )
        if isinstance(failure, deterministic):
            return True
    return isinstance(
        failure,
        (
            EgressDestinationRefusedError,
            VertexServiceAccountKeyRequiredError,
            EnvMissingException,
        ),
    )


def stop_retrying(attempts: int) -> Callable[[RetryCallState], bool]:
    """Stop after `attempts`, except that one fast transient provider error earns a retry."""

    def should_stop(state: RetryCallState) -> bool:
        if state.attempt_number < attempts:
            return False
        if state.attempt_number >= 2:
            return True
        outcome = state.outcome
        failure = outcome.exception() if outcome is not None else None
        return (
            not is_transient_provider_error(failure)
            or state.seconds_since_start > FAST_FAILURE_SECONDS
        )

    return should_stop


def evaluation_timed_out_result(
    max_seconds: Optional[float],
) -> EvaluationResultError:
    """The answer for an entry the batch stopped waiting for.

    Shared, so an evaluator that overrides `evaluate_batch` and enforces the
    deadline itself reports the same `EvaluationTimeout` the base class does.
    """
    return EvaluationResultError(
        error_type="EvaluationTimeout",
        details=(
            f"The evaluation did not finish within {max_seconds} seconds and "
            "was abandoned. The model call it waits on is unreachable or "
            "slower than the evaluation timeout allows."
        ),
        traceback=[],
    )


TResult = TypeVar("TResult", bound=EvaluationResult)

SingleEvaluationResult = Union[
    EvaluationResult, EvaluationResultSkipped, EvaluationResultError
]

BatchEvaluationResult = List[SingleEvaluationResult]


@dataclass
class EnvMissingException(Exception):
    message: str


models_providers_env_vars = {
    "openai": ["OPENAI_API_KEY", "OPENAI_BASE_URL"],
    "azure": [
        "AZURE_OPENAI_API_KEY",
        "AZURE_OPENAI_ENDPOINT",
        "AZURE_DEPLOYMENT_NAME",
        "AZURE_EMBEDDINGS_DEPLOYMENT_NAME",
        # litellm
        "AZURE_API_KEY",
        "AZURE_API_BASE",
    ],
    "groq": ["GROQ_API_KEY"],
    "anthropic": ["ANTHROPIC_API_KEY"],
    "vertex_ai": ["GOOGLE_APPLICATION_CREDENTIALS"],
}

models_env_vars = [env for envs in models_providers_env_vars.values() for env in envs]

_provider_labels = {
    "openai": "OpenAI",
    "azure": "Azure OpenAI",
    "groq": "Groq",
    "anthropic": "Anthropic",
    "vertex_ai": "Vertex AI",
}


def missing_env_message(var: str) -> str:
    """What the user reads when an evaluator's provider setup is missing, and how to fix it."""
    provider = next(
        (
            _provider_labels[name]
            for name, envs in models_providers_env_vars.items()
            if var in envs
        ),
        "its provider",
    )
    return (
        f"{var} is not set, and this evaluator needs it to call {provider}. "
        f"Set {var} in the environment LangWatch runs in, then run the evaluation again."
    )

# Evaluator env vars that choose where the evaluator's own calls are sent.
ENDPOINT_ENV_SUFFIXES = ("_ENDPOINT", "_BASE_URL", "_API_BASE", "_URL")


class BaseEvaluator(BaseModel, Generic[TEntry, TSettings, TResult], ABC):
    default_settings: ClassVar[TSettings]  # type: ignore
    settings: TSettings = Field(default=None)
    env: Optional[dict[str, str]] = None
    entry: Optional[TEntry] = (
        None  # dummy field just to read the type later when creating the routes
    )
    result: Optional[TResult] = (
        None  # dummy field just to read the type later when creating the route
    )

    name: ClassVar[str]
    category: ClassVar[EvalCategories]
    env_vars: ClassVar[list[str]] = []
    docs_url: ClassVar[str] = ""
    is_guardrail: ClassVar[bool] = False
    __preloaded: ClassVar[bool] = False

    def __init__(self, **kwargs):
        if "settings" not in kwargs:
            kwargs["settings"] = self.default_settings
        super().__init__(**kwargs)
        if not self.__preloaded:
            self.__class__.preload()
        # Library callers construct an evaluator and call `evaluate` directly
        # on the same thread; binding here is what makes their `env` reach the
        # model call. `evaluate_batch` does not rely on it: every entry is
        # scoped explicitly, whichever worker thread it lands on.
        bind_request_env(self.env)

    @classmethod
    def preload(cls):
        cls.__preloaded = True

    def get_env(self, var: str):
        if (
            var not in self.env_vars
            and var not in models_env_vars
            and (self.env is None or var not in self.env)
        ):
            raise ValueError(
                f"Variable {var} not defined in evaluator env_vars, cannot access it."
            )

        if self.env is not None and var in self.env:
            return self.env[var]
        # The server's own values never pair with an endpoint the request chose.
        if self.env and any(
            name.endswith(ENDPOINT_ENV_SUFFIXES) and name in self.env
            for name in self.env_vars
        ):
            raise RequestEndpointWithoutKeyError(
                f"Variable {var} must be supplied with the request that sets the endpoint."
            )
        try:
            return os.environ[var]
        except KeyError:
            raise EnvMissingException(missing_env_message(var))

    def evaluate(self, entry: TEntry) -> SingleEvaluationResult:
        raise NotImplementedError("This method should be implemented by subclasses.")

    def _evaluate_entry(self, entry, retries=0, restore_tqdm=True):
        _disable_tqdm()
        # Every entry runs through here, on whatever worker thread the batch
        # executor picked, so this is the one place that binds the request env
        # for the model call underneath. Scoped, because executor threads are
        # reused and must not carry one request's credentials into the next.
        # The usage collection is scoped the same way, and covers every retry:
        # each attempt that reached a model was billed.
        with request_env(self.env), collect_usage() as usage:
            result = self.__evaluate_entry_bound(entry, retries, restore_tqdm)
        models = usage.models()
        if models and hasattr(result, "usage"):
            result.usage = models
        return result

    def __evaluate_entry_bound(self, entry, retries, restore_tqdm):
        try:
            retryer = Retrying(
                # Retrying a deterministic failure only burns time and can push
                # one evaluation past the caller's request timeout, turning a
                # clear "content policy violation" into an opaque timeout.
                retry=retry_if_exception(lambda failure: not never_retried(failure)),
                stop=stop_retrying(retries),
                wait=wait_random_exponential(
                    multiplier=1,
                    min=RETRY_MIN_WAIT_SECONDS,
                    max=RETRY_MAX_WAIT_SECONDS,
                ),
                reraise=True,
            )
            return retryer(self.evaluate, entry)
        except Exception as exception:
            return EvaluationResultError(
                error_type=type(exception).__name__,
                details=str(exception),
                traceback=list(
                    traceback.TracebackException.from_exception(exception).format()
                ),
            )
        finally:
            if restore_tqdm:
                _restore_tqdm()

    def evaluate_batch(
        self,
        data: List[TEntry],
        index=0,
        max_evaluations_in_parallel=50,
        retries=DEFAULT_RETRIES,
        max_seconds: Optional[float] = None,
        _executor_ref: Optional[Callable[[ThreadPoolExecutor], None]] = None,
    ) -> BatchEvaluationResult:
        """Evaluate every entry, and give up on the ones that overrun.

        `max_seconds` bounds the whole batch. An entry waits on a model call
        over the network, and that call can stall for as long as the socket
        stays open, so without a bound this method can wait forever. On a
        long-lived server the caller of this method holds a concurrency slot
        while it waits, and slots lost this way never come back.

        A batch that runs out of time keeps the results it has, reports the
        rest as `EvaluationTimeout` errors, and returns. The overrunning work
        is abandoned rather than waited on: a thread parked in a socket read
        cannot be interrupted, and waiting for it is the hang itself.
        """
        _restore_tqdm()
        results: list[SingleEvaluationResult] = [
            EvaluationResultSkipped(details="not processed")
        ] * len(data)
        deadline = None if max_seconds is None else time.monotonic() + max_seconds
        executor = ThreadPoolExecutor(max_workers=max_evaluations_in_parallel)
        try:
            future_to_index = {
                executor.submit(
                    self._evaluate_entry, entry, retries, restore_tqdm=False
                ): idx
                for idx, entry in enumerate(data)
            }

            if _executor_ref is not None:
                _executor_ref(executor)

            not_done = list(future_to_index.keys())
            with tqdm_auto(total=len(future_to_index), position=index) as progress:
                try:
                    while not_done:
                        if hasattr(
                            executor, "interrupted"
                        ) and executor.__getattribute__("interrupted"):
                            raise KeyboardInterrupt()
                        if deadline is not None and time.monotonic() >= deadline:
                            break
                        done, not_done = wait(
                            not_done, timeout=0.1, return_when=FIRST_COMPLETED
                        )
                        for future in done:
                            idx = future_to_index[future]
                            results[idx] = future.result()
                            progress.update(1)
                except KeyboardInterrupt:
                    executor.shutdown(wait=False, cancel_futures=True)
                    raise

            for future in not_done:
                idx = future_to_index[future]
                # A future can land between the deadline check and here. Its
                # answer is real work already paid for, so keep it.
                results[idx] = (
                    future.result()
                    if future.done() and not future.cancelled()
                    else evaluation_timed_out_result(max_seconds)
                )
        finally:
            # Never wait: the entries still running are the ones that
            # overran, and blocking on them here would hold the slot this
            # deadline exists to give back.
            executor.shutdown(wait=False, cancel_futures=True)

        _restore_tqdm()
        return results


_original_tqdm_init = tqdm.__init__
_original_tqdm_notebook_init = tqdm_notebook.__init__
_tqdm_disabled_once = False


# Hack to disable tqdm output from Ragas and other libraries and use the one from langevals instead
def _disable_tqdm():
    global _tqdm_disabled_once
    if not _tqdm_disabled_once:
        time.sleep(0.1)
        _tqdm_disabled_once = True
    tqdm.__init__ = partialmethod(tqdm.__init__, disable=True)  # type: ignore
    tqdm_notebook.__init__ = partialmethod(tqdm_notebook.__init__, disable=True)  # type: ignore


def _restore_tqdm():
    global _tqdm_disabled_once
    _tqdm_disabled_once = False

    tqdm.__init__ = _original_tqdm_init
    tqdm_notebook.__init__ = _original_tqdm_notebook_init
