"""
langwatch.evaluation - Online Evaluations and Guardrails API

This module provides the ability to run evaluators and guardrails in real-time
against LLM inputs/outputs.

Example:
    ```python
    import langwatch

    # Run a guardrail
    guardrail = langwatch.evaluation.evaluate(
        "presidio/pii_detection",
        data={"input": user_input, "output": generated_response},
        name="PII Detection",
        as_guardrail=True,
    )

    if not guardrail.passed:
        return "I'm sorry, I can't do that."
    ```

This module also provides backward compatibility for the deprecated evaluation/experiment API.
For batch experiments, use `langwatch.experiment` instead.
"""
import builtins
import json
import warnings
from contextlib import contextmanager
from typing import Any, Dict, Iterator, List, Literal, Optional, Union, cast, TYPE_CHECKING
from uuid import UUID

import httpx
from opentelemetry.trace import format_span_id, format_trace_id
from tenacity import (
    retry,
    retry_if_exception,
    stop_after_attempt,
    wait_exponential,
    wait_random,
)
import langwatch
from langwatch.domain import SpanTimestamps
from langwatch.http_client import create_async_client, create_client
from langwatch_ksuid import generate as generate_ksuid
from langwatch.telemetry.span import LangWatchSpan
from langwatch.telemetry.context import get_current_span
from langwatch.state import get_api_key, get_endpoint, get_instance
from langwatch.attributes import AttributeKey
from langwatch.utils.auth import build_request_headers
from langwatch.utils.evaluate_stream import EVALUATE_ACCEPT, settled_evaluate_response
from langwatch.utils.exceptions import better_raise_for_status
from langwatch.utils.transformation import SerializableWithStringFallback
from pydantic import BaseModel

from langwatch.types import (
    Conversation,
    EvaluationResult,
    EvaluationTimestamps,
    Money,
    MoneyDict,
    SpanMetrics,
    RAGChunk,
    TypedValueEvaluationResult,
    TypedValueGuardrailResult,
    TypedValueJson,
)
from langwatch.utils.exceptions import capture_exception

# Re-export from experiment module for backward compatibility
from langwatch.experiment.experiment import Experiment as _Experiment
from langwatch.experiment.platform_run import (
    run as _experiment_run,
    ExperimentRunResult,
    ExperimentRunSummary,
    ExperimentNotFoundError,
    ExperimentTimeoutError,
    ExperimentRunFailedError,
    ExperimentsApiError,
    TargetStats,
    EvaluatorStats,
)

if TYPE_CHECKING:
    from langwatch.telemetry.tracing import LangWatchTrace


# Gateway/edge codes that mean "the request didn't reach a healthy origin or the
# origin took too long", plus 499 for a call a deploy cut before it finished.
# A 500 the evaluator itself returned is a deterministic problem retrying won't fix.
_RETRYABLE_STATUS_CODES = frozenset({499, 502, 503, 504, 524})
_TIMEOUT_STATUS_CODES = frozenset({504, 524})


def _is_transient_evaluator_error(exc: BaseException) -> bool:
    # A body cut mid-read (a deploy, a dropped proxy connection) raises before any status exists.
    if isinstance(
        exc,
        (httpx.TimeoutException, httpx.ConnectError, httpx.RemoteProtocolError, httpx.ReadError),
    ):
        return True
    if isinstance(exc, httpx.HTTPStatusError):
        return (
            exc.response.status_code in _RETRYABLE_STATUS_CODES
            and not _marked_not_retryable(exc.response)
        )
    return False


def _marked_not_retryable(response: httpx.Response) -> bool:
    # LangWatch says `retryable: false` when sending the call again would judge it again,
    # such as the 504 a plain JSON call gets while its judge goes on.
    try:
        body = response.json()
    except ValueError:
        return False
    return isinstance(body, dict) and body.get("retryable") is False


_retry_evaluator_call = retry(
    retry=retry_if_exception(_is_transient_evaluator_error),
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=1, min=2, max=10) + wait_random(0, 1),
    reraise=True,
)


# ============================================================================
# Online Evaluation / Guardrail Types
# ============================================================================

class BasicEvaluateData(BaseModel):
    """Helper class for structuring evaluation data."""

    input: Optional[str] = None
    output: Optional[str] = None
    expected_output: Optional[str] = None
    contexts: Optional[Union[List[RAGChunk], List[str]]] = None
    expected_contexts: Optional[Union[List[RAGChunk], List[str]]] = None
    conversation: Optional[Conversation] = None


class EvaluationResultModel(BaseModel):
    """Result model returned from running an evaluator."""

    status: Literal["processed", "skipped", "error"]
    passed: Optional[bool] = None
    score: Optional[float] = None
    details: Optional[str] = None
    label: Optional[str] = None
    cost: Optional[Money] = None
    error_type: Optional[str] = None


# ============================================================================
# Online Evaluation / Guardrail Functions
# ============================================================================


def evaluate(
    slug: str,
    data: Union[BasicEvaluateData, Dict[str, Any]],
    name: Optional[str] = None,
    settings: Optional[Dict[str, Any]] = None,
    as_guardrail: bool = False,
    thread_id: Optional[str] = None,
) -> EvaluationResultModel:
    """
    Run an evaluator or guardrail against provided data.

    Creates an OpenTelemetry span attached to the current trace context,
    calls the LangWatch evaluation API, and returns the result.

    Args:
        slug: The evaluator slug (e.g., "presidio/pii_detection", "langevals/llm_boolean")
        data: Data to pass to the evaluator (input, output, contexts, etc.)
        name: Human-readable name for this evaluation
        settings: Evaluator-specific settings
        as_guardrail: Whether to run as a guardrail. A guardrail that could not run answers
            status="error" with passed=True, except on a timeout and for
            "presidio/pii_detection", which answer passed=False. A timeout counts on any try, so a
            retry that errors too stays passed=False. An answer from LangWatch that says
            passed=False is kept, whatever a retry meets, and so is the refusal of a thread the
            API key may not read.
        thread_id: A guardrail whose evaluator reads the conversation is given this thread's
            stored turns, in a project with release_guardrails_block_unjudged on; any other
            ignores it. The API key needs traces:view. Also send the newest message in data.
            Evaluators that read the whole conversation need the full list, newest turn
            included, as data["conversation"], which replaces the stored turns.

    Returns:
        EvaluationResultModel with status, passed, score, details, label, and cost

    Example:
        ```python
        import langwatch

        # Run as a guardrail (synchronous evaluation that can block responses)
        guardrail = langwatch.evaluation.evaluate(
            "presidio/pii_detection",
            data={"input": user_input, "output": generated_response},
            name="PII Detection Guardrail",
            as_guardrail=True,
        )

        if not guardrail.passed:
            print("PII detected:", guardrail.details)
            return "Sorry, I cannot process that request."
        ```
    """
    with langwatch.span(
        name=name or slug, type="guardrail" if as_guardrail else "evaluation"
    ) as span:
        try:
            request_params = _prepare_data(
                slug=slug,
                name=name,
                data=data,
                settings=settings,
                span=span,
                as_guardrail=as_guardrail,
                thread_id=thread_id,
            )
        except Exception as e:
            return _handle_exception(e, span, as_guardrail, slug)
        refusals = _GuardrailRefusals(
            as_guardrail=as_guardrail, asks_thread=thread_id is not None
        )

        @_retry_evaluator_call
        def _post() -> httpx.Response:
            with create_client(timeout=900) as client:
                with refusals.noting_timeouts():
                    response = settled_evaluate_response(client.post(**request_params))
                refusals.note(response)
                better_raise_for_status(response)
                return response

        try:
            response = _post()
        except Exception as e:
            return _handle_exception(
                e, span, as_guardrail, slug, is_refused=refusals.received
            )

        return _handle_response(
            refusals.applied_to(response.json()), span, as_guardrail
        )

    raise ValueError("Evaluate failed due to issue creating span")


async def async_evaluate(
    slug: str,
    data: Union[BasicEvaluateData, Dict[str, Any]],
    name: Optional[str] = None,
    settings: Optional[Dict[str, Any]] = None,
    as_guardrail: bool = False,
    thread_id: Optional[str] = None,
) -> EvaluationResultModel:
    """
    Async version of evaluate().

    Run an evaluator or guardrail against provided data asynchronously.

    Args:
        slug: The evaluator slug (e.g., "presidio/pii_detection", "langevals/llm_boolean")
        data: Data to pass to the evaluator (input, output, contexts, etc.)
        name: Human-readable name for this evaluation
        settings: Evaluator-specific settings
        as_guardrail: Whether to run as a guardrail. A guardrail that could not run answers
            status="error" with passed=True, except on a timeout and for
            "presidio/pii_detection", which answer passed=False. A timeout counts on any try, so a
            retry that errors too stays passed=False. An answer from LangWatch that says
            passed=False is kept, whatever a retry meets, and so is the refusal of a thread the
            API key may not read.
        thread_id: A guardrail whose evaluator reads the conversation is given this thread's
            stored turns, in a project with release_guardrails_block_unjudged on; any other
            ignores it. The API key needs traces:view. Also send the newest message in data.
            Evaluators that read the whole conversation need the full list, newest turn
            included, as data["conversation"], which replaces the stored turns.

    Returns:
        EvaluationResultModel with status, passed, score, details, label, and cost

    Example:
        ```python
        import langwatch

        # Run as an online evaluation (async scoring for monitoring)
        result = await langwatch.evaluation.async_evaluate(
            "langevals/llm_boolean",
            data={"input": question, "output": response},
            name="Quality Check",
            settings={"prompt": "Check if the response answers the question."},
        )

        print("Score:", result.score)
        ```
    """
    with langwatch.span(
        name=name or slug, type="guardrail" if as_guardrail else "evaluation"
    ) as span:
        try:
            request_params = _prepare_data(
                slug=slug,
                name=name,
                data=data,
                settings=settings,
                span=span,
                as_guardrail=as_guardrail,
                thread_id=thread_id,
            )
        except Exception as e:
            return _handle_exception(e, span, as_guardrail, slug)
        refusals = _GuardrailRefusals(
            as_guardrail=as_guardrail, asks_thread=thread_id is not None
        )

        @_retry_evaluator_call
        async def _post() -> httpx.Response:
            async with create_async_client(timeout=900) as client:
                with refusals.noting_timeouts():
                    response = settled_evaluate_response(
                        await client.post(**request_params)
                    )
                refusals.note(response)
                better_raise_for_status(response)
                return response

        try:
            response = await _post()
        except Exception as e:
            return _handle_exception(
                e, span, as_guardrail, slug, is_refused=refusals.received
            )

        return _handle_response(
            refusals.applied_to(response.json()), span, as_guardrail
        )

    raise ValueError("Async evaluate failed due to issue creating span")


def _merge_keyword_data(
    data: Optional[Union[BasicEvaluateData, Dict[str, Any]]] = None,
    **fields: Any,
) -> Dict[str, Any]:
    """Fold keyword fields (input=, output=, ...) into one data dict; None fields are skipped."""
    merged: Dict[str, Any] = (
        data.model_dump(exclude_unset=True, exclude_none=True)
        if isinstance(data, BasicEvaluateData)
        else dict(data or {})
    )
    merged.update({key: value for key, value in fields.items() if value is not None})
    return merged


def _prepare_data(
    slug: str,
    name: Optional[str],
    data: Union[BasicEvaluateData, Dict[str, Any]],
    settings: Optional[Dict[str, Any]] = None,
    span: Optional["LangWatchSpan"] = None,
    as_guardrail: bool = False,
    thread_id: Optional[str] = None,
):
    """Prepare request data for the evaluation API."""
    trace_data: Dict[str, Any] = {}

    span_ctx = get_current_span().get_span_context()
    if span_ctx and span_ctx.is_valid:
        trace_data["trace_id"] = format_trace_id(span_ctx.trace_id)
        trace_data["span_id"] = format_span_id(span_ctx.span_id)

    dataDict: Dict[str, Any] = {
        **trace_data,
        **(
            data.model_dump(exclude_unset=True, exclude_none=True)
            if isinstance(data, BasicEvaluateData)
            else data or {}
        ),
    }

    if span:
        span.update(
            input=TypedValueJson(type="json", value=dataDict),
            params=settings,  # type: ignore
        )

    client = get_instance()

    return {
        "url": get_endpoint() + f"/api/v1/evaluations/{slug}/evaluate",
        "json": {
            "trace_id": (
                None
                if client and client.disable_sending
                else (
                    format_trace_id(span_ctx.trace_id)
                    if span_ctx and span_ctx.is_valid
                    else None
                )
            ),
            "span_id": (
                None
                if client and client.disable_sending
                else (
                    format_span_id(span_ctx.span_id)
                    if span_ctx and span_ctx.is_valid
                    else None
                )
            ),
            "name": name,
            "data": _json_safe(dataDict),
            "settings": _json_safe(settings),
            "as_guardrail": as_guardrail,
            **({} if thread_id is None else {"thread_id": thread_id}),
        },
        "headers": {
            **build_request_headers(get_api_key()),
            "Accept": EVALUATE_ACCEPT,
        },
    }


class _EvaluateRequestEncoder(SerializableWithStringFallback):
    """Sends pandas NA/NaT as null and numpy values as plain numbers and lists."""

    def default(self, o: Any) -> Any:
        if builtins.type(o).__name__ in ("NAType", "NaTType"):
            return None
        if hasattr(o, "dtype") and hasattr(o, "tolist"):
            return self.encode_safe(o.tolist())
        return super().default(o)

    def encode_safe(self, value: Any) -> Any:
        return json.loads(json.dumps(value, cls=SerializableWithStringFallback))


_CONTEXT_FIELDS = ("contexts", "expected_contexts")


def _json_safe(value: Any) -> Any:
    """Turn pandas NaN into None and non-JSON values (numpy, objects) into JSON."""
    safe = json.loads(json.dumps(value, cls=_EvaluateRequestEncoder))
    if isinstance(safe, dict):
        for field in _CONTEXT_FIELDS:
            if isinstance(safe.get(field), list):
                safe[field] = ["" if item is None else item for item in safe[field]]
    return safe


def _handle_response(
    response: Dict[str, Any],
    span: Optional["LangWatchSpan"] = None,
    as_guardrail: bool = False,
) -> EvaluationResultModel:
    """Handle API response and update span."""
    result = EvaluationResultModel.model_validate(response)
    if span:
        span.update(
            output=(
                TypedValueGuardrailResult(
                    type="guardrail_result",
                    value=cast(
                        EvaluationResult,
                        result.model_dump(exclude_unset=True, exclude_none=True),
                    ),
                )
                if as_guardrail
                else TypedValueEvaluationResult(
                    type="evaluation_result",
                    value=cast(
                        EvaluationResult,
                        result.model_dump(exclude_unset=True, exclude_none=True),
                    ),
                )
            )
        )
        if result.cost:
            span.update(
                metrics=SpanMetrics(
                    cost=result.cost.amount,
                )
            )

    return result


# Guardrails whose failed call answers passed=False, so unchecked text is not let through.
# The evaluate API applies the same rule: evaluation-guardrail.rules.ts (ADR-213, v4).
_FAIL_CLOSED_GUARDRAILS = frozenset({"presidio/pii_detection"})


class _GuardrailRefusals:
    """Whether any attempt of one guardrail call was answered as not passed, or ran out of time."""

    def __init__(self, as_guardrail: bool, asks_thread: bool):
        self._as_guardrail = as_guardrail
        self._asks_thread = asks_thread
        self.received = False
        self._is_timed_out = False

    def note(self, response: httpx.Response) -> None:
        if not self._as_guardrail:
            return
        # A thread the API key may not read is refused before the guardrail runs.
        if self._asks_thread and response.status_code in (401, 403):
            self.received = True
        elif response.is_error and (
            response.status_code in _TIMEOUT_STATUS_CODES
            or _answers_not_passed(response)
        ):
            self.received = True
            self._is_timed_out |= response.status_code in _TIMEOUT_STATUS_CODES

    @contextmanager
    def noting_timeouts(self) -> Iterator[None]:
        """Keeps a try that ran out of time, whatever a later try fails with."""
        try:
            yield
        except httpx.TimeoutException:
            if self._as_guardrail:
                self.received = True
                self._is_timed_out = True
            raise

    def applied_to(self, body: Dict[str, Any]) -> Dict[str, Any]:
        """The answer with passed=False where it errored after a try that ran out of time."""
        if self._is_timed_out and body.get("status") == "error":
            return {**body, "passed": False}
        return body


def _answers_not_passed(response: httpx.Response) -> bool:
    try:
        body = response.json()
    except (ValueError, httpx.HTTPError):
        return False
    return isinstance(body, dict) and body.get("passed") is False


def _is_timeout(e: Exception) -> bool:
    """Whether the call ran out of time, here or at LangWatch: its text was never judged."""
    if isinstance(e, httpx.HTTPStatusError):
        return e.response.status_code in _TIMEOUT_STATUS_CODES
    return isinstance(e, httpx.TimeoutException)


def _handle_exception(
    e: Exception,
    span: Optional["LangWatchSpan"] = None,
    as_guardrail: bool = False,
    slug: Optional[str] = None,
    is_refused: bool = False,
) -> EvaluationResultModel:
    """Handle exceptions during evaluation."""
    response: Dict[str, Any] = {
        "status": "error",
        "details": repr(e),
    }
    if as_guardrail:
        response["passed"] = (
            slug not in _FAIL_CLOSED_GUARDRAILS
            and not is_refused
            and not _is_timeout(e)
        )
    return _handle_response(
        response,
        span,
        as_guardrail,
    )


_builtin_type = builtins.type


def _evaluation_result_attributes(
    *,
    evaluation_id: str,
    name: str,
    type: Optional[str],
    is_guardrail: Optional[bool],
    status: str,
    passed: Optional[bool],
    score: Optional[float],
    label: Optional[str],
    details: Optional[str],
    cost: Optional[MoneyDict],
    error: Optional[Exception],
) -> Dict[str, Any]:
    """The attributes of a `gen_ai.evaluation.result` event: the convention's, then LangWatch's."""
    attributes: Dict[str, Any] = {
        AttributeKey.GenAIEvaluationName: name,
        AttributeKey.GenAIEvaluationScoreValue: score,
        AttributeKey.GenAIEvaluationScoreLabel: label,
        AttributeKey.GenAIEvaluationExplanation: details,
        AttributeKey.LangWatchEvaluationId: evaluation_id,
        AttributeKey.LangWatchEvaluationType: type,
        AttributeKey.LangWatchEvaluationStatus: status,
        AttributeKey.LangWatchEvaluationPassed: passed,
        AttributeKey.LangWatchEvaluationIsGuardrail: is_guardrail,
    }
    if cost:
        attributes[AttributeKey.LangWatchEvaluationCostAmount] = float(cost["amount"])
        attributes[AttributeKey.LangWatchEvaluationCostCurrency] = cost["currency"]
    if error is not None:
        captured = capture_exception(error)
        attributes[AttributeKey.ErrorType] = _builtin_type(error).__name__
        attributes[AttributeKey.ExceptionMessage] = captured["message"]
        attributes[AttributeKey.ExceptionStacktrace] = "".join(
            captured["stacktrace"]
        )
    # OpenTelemetry attribute values cannot be None: an absent value is left off the event.
    return {key: value for key, value in attributes.items() if value is not None}


def _add_evaluation(  # type: ignore
    *,
    span: Optional["LangWatchSpan"] = None,
    evaluation_id: Optional[str] = None,
    name: str,
    type: Optional[str] = None,
    is_guardrail: Optional[bool] = None,
    status: Literal["processed", "skipped", "error"] = "processed",
    passed: Optional[bool] = None,
    score: Optional[float] = None,
    label: Optional[str] = None,
    details: Optional[str] = None,
    cost: Optional[Union[Money, MoneyDict, float]] = None,
    error: Optional[Exception] = None,
    timestamps: Optional[EvaluationTimestamps] = None,
):
    """Add a manual evaluation result to a span."""
    if not span or not span.trace:
        raise ValueError("No span or trace found, could not add evaluation to span")

    evaluation_result = EvaluationResult(status=status)
    if passed is not None:
        evaluation_result["passed"] = passed
    if score is not None:
        evaluation_result["score"] = score
    if label is not None:
        evaluation_result["label"] = label
    if details is not None:
        evaluation_result["details"] = details
    if cost is not None:
        if isinstance(cost, Money):
            evaluation_result["cost"] = {
                "currency": cost.currency,
                "amount": cost.amount,
            }
        elif isinstance(cost, float) or isinstance(cost, int):
            evaluation_result["cost"] = {"currency": "USD", "amount": cost}
        else:
            evaluation_result["cost"] = cost

    eval_span_created = False
    eval_span = span

    if not span or span.type != "evaluation":
        eval_span = langwatch.span(
            type="evaluation", span_context=span.get_span_context() if span else None
        )
        eval_span_created = True

    try:
        eval_span.update(
            name=name,
            output=TypedValueEvaluationResult(
                type="evaluation_result",
                value=evaluation_result,
            ),
            error=error,
            timestamps=(
                SpanTimestamps(
                    started_at=(
                        timestamps["started_at"]
                        if "started_at" in timestamps and timestamps["started_at"]
                        else cast(int, None)
                    ),
                    finished_at=(
                        timestamps["finished_at"]
                        if "finished_at" in timestamps and timestamps["finished_at"]
                        else cast(int, None)
                    ),
                )
                if timestamps
                else None
            ),
        )
        if "cost" in evaluation_result and evaluation_result["cost"]:
            eval_span.update(
                metrics=SpanMetrics(cost=evaluation_result["cost"]["amount"])
            )

        span.add_event(
            AttributeKey.GenAIEvaluationResult,
            _evaluation_result_attributes(
                evaluation_id=evaluation_id or str(generate_ksuid("eval")),
                name=name,
                type=type,
                is_guardrail=is_guardrail,
                status=status,
                passed=passed,
                score=score,
                label=label,
                details=details,
                cost=evaluation_result.get("cost"),
                error=error,
            ),
            timestamp=(
                timestamps["finished_at"] * 1_000_000
                if timestamps and timestamps.get("finished_at")
                else None
            ),
        )

    finally:
        # If the span was created by the function, we need to end it
        if eval_span_created:
            eval_span.end()


# ============================================================================
# Deprecated Backward Compatibility for Experiment API
# ============================================================================

# Deprecated aliases for old names
EvaluationRunResult = ExperimentRunResult
EvaluationRunSummary = ExperimentRunSummary
EvaluationNotFoundError = ExperimentNotFoundError
EvaluationTimeoutError = ExperimentTimeoutError
EvaluationRunFailedError = ExperimentRunFailedError
EvaluationsApiError = ExperimentsApiError

# Keep Evaluation as alias to Experiment for backward compatibility
Evaluation = _Experiment


def run(*args, **kwargs) -> ExperimentRunResult:
    """
    Deprecated: Use langwatch.experiment.run() instead.

    This function runs a platform-configured experiment.
    """
    warnings.warn(
        "langwatch.evaluation.run() is deprecated, use langwatch.experiment.run() instead",
        DeprecationWarning,
        stacklevel=2,
    )
    return _experiment_run(*args, **kwargs)


def init(name: str, *, run_id: Optional[str] = None) -> _Experiment:
    """
    Deprecated: Use langwatch.experiment.init() instead.

    This function initializes an SDK-defined experiment.
    """
    warnings.warn(
        "langwatch.evaluation.init() is deprecated, use langwatch.experiment.init() instead",
        DeprecationWarning,
        stacklevel=2,
    )
    experiment = _Experiment(name, run_id=run_id)
    experiment.init()
    return experiment


__all__ = [
    # Online Evaluation / Guardrails API (new, recommended)
    "evaluate",
    "async_evaluate",
    "BasicEvaluateData",
    "EvaluationResultModel",
    # Deprecated experiment compatibility
    "init",
    "run",
    "Evaluation",
    # Old names (deprecated)
    "EvaluationRunResult",
    "EvaluationRunSummary",
    "EvaluationNotFoundError",
    "EvaluationTimeoutError",
    "EvaluationRunFailedError",
    "EvaluationsApiError",
    # New experiment names (prefer langwatch.experiment)
    "ExperimentRunResult",
    "ExperimentRunSummary",
    "ExperimentNotFoundError",
    "ExperimentTimeoutError",
    "ExperimentRunFailedError",
    "ExperimentsApiError",
    "TargetStats",
    "EvaluatorStats",
]
