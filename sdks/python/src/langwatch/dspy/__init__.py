from contextlib import contextmanager
import logging
import random
import re
import time
import warnings
import dspy
from typing import Callable, List, Optional, Any, Type, Union
from langwatch.utils.auth import build_request_headers
from langwatch.utils.exceptions import better_raise_for_status
from langwatch.utils.transformation import SerializableWithStringFallback, truncate_object_recursively
from langwatch.utils.utils import safe_get
from langwatch.telemetry.tracing import LangWatchTrace
from typing_extensions import TypedDict
import langwatch
import httpx
from langwatch.http_client import create_client
import json
from pydantic import BaseModel
from dspy.predict import Predict
from dspy.teleprompt import (
    Teleprompter,
    BootstrapFewShot,
    BootstrapFewShotWithRandomSearch,
    COPRO,
    MIPROv2,
    GEPA,
)
import dspy.teleprompt.copro_optimizer as copro_optimizer
from gepa.core.callbacks import OptimizationEndEvent, ValsetEvaluatedEvent
from dspy.signatures.signature import SignatureMeta
from dspy.primitives.prediction import Prediction, Completions
from dspy.primitives.example import Example
from pydantic.fields import FieldInfo
from coolname import generate_slug
from retry import retry
from tenacity import (
    retry as tenacity_retry,
    retry_if_exception,
    stop_after_attempt,
    wait_exponential,
)
from dspy.evaluate.evaluate import Evaluate
from dspy.utils.callback import with_callbacks

logger = logging.getLogger("langwatch.dspy")

# Steps that could not be sent stay buffered and ride along with the next
# step. The cap only matters during a long platform outage, when it bounds
# how much optimization telemetry accumulates in memory.
MAX_BUFFERED_STEPS = 50

# `/api/v1/dspy/log_steps` refuses bodies over its 20 MB `bodyLimit` with a 413,
# a client error no retry can fix. Buffered steps are posted in bodies that
# stay within it, so a buffer that grew during an outage is delivered in
# several accepted requests instead of being refused whole.
MAX_STEPS_BODY_BYTES = 20 * 1024 * 1024


def _is_transient_error(error: BaseException) -> bool:
    """Transport failures, 5xx, 408 and 429 are retryable; any other 4xx is
    a real answer. `httpx.NetworkError` covers connect, read, write and
    close, so a reset mid-request is retried like a refused connection."""
    if isinstance(error, (httpx.TimeoutException, httpx.NetworkError)):
        return True
    if not isinstance(error, httpx.HTTPStatusError):
        return False
    status = error.response.status_code
    return status >= 500 or status in (408, 429)


_retry_on_transient = tenacity_retry(
    retry=retry_if_exception(_is_transient_error),
    stop=stop_after_attempt(3),
    wait=wait_exponential(multiplier=1, min=2, max=10),
    reraise=True,
)


class SerializableAndPydanticEncoder(json.JSONEncoder):
    def default(self, o):
        classname = f"{o.__class__.__module__}.{o.__class__.__name__}"
        if isinstance(o, FieldInfo):
            return {"__class__": classname} | {
                "field_type": o.json_schema_extra.get("__dspy_field_type", None),  # type: ignore
                "prefix": o.json_schema_extra.get("prefix", None),  # type: ignore
                "desc": o.json_schema_extra.get("desc", None),  # type: ignore
            }
        if isinstance(o, set):
            return list(o)
        if isinstance(o, Prediction):
            return {"__class__": classname} | {
                **o.__dict__.get("_store", {}),
                **{
                    k: v
                    for k, v in o.__dict__.items()
                    if k not in ["_store", "_completions"]
                },
            }
        if isinstance(o, Predict):
            return {"__class__": classname} | o.__dict__
        if isinstance(o, Example):
            return {"__class__": classname} | o.__dict__
        if isinstance(o, SignatureMeta):
            return {"__class__": classname} | {
                "signature": o.signature,
                "instructions": o.instructions,
                "fields": o.fields,
            }
        if isinstance(o, dspy.LM):
            return {"__class__": classname} | {
                "model": o.model,
                "kwargs": {
                    k: v
                    for k, v in o.kwargs.items()
                    if k in ["temperature", "max_tokens"]
                },
            }
        if isinstance(o, Completions):
            return {"__class__": classname} | o.__dict__
        if isinstance(o, BaseModel):
            try:
                return o.model_dump(exclude_unset=True)
            except Exception as e:
                if 'MockValSer' in str(e):
                    return {
                        key: getattr(o, key)
                        for key in o.model_fields.keys()
                        if hasattr(o, key) and getattr(o, key) is not None
                    }
                raise
        try:
            return super().default(o)
        except:
            return str(o)


class DSPyLLMCall(TypedDict, total=False):
    __class__: str
    model: Optional[str] = None
    response: Any
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    cost: Optional[float] = None


class Timestamps(BaseModel):
    created_at: int


class DSPyTrace(BaseModel):
    input: Any
    pred: Any


class DSPyExample(BaseModel):
    example: Any
    pred: Any
    score: float
    trace: Optional[List[DSPyTrace]]


class DSPyPredictor(BaseModel):
    name: str
    predictor: Any


class DSPyOptimizer(BaseModel):
    name: str
    parameters: Any


def metric_score(result: Any) -> float:
    """The number in a metric result.

    A metric returns a bool or a float, or, for GEPA, a `dspy.Prediction`
    (or a dict) carrying `score` next to the written `feedback`.
    """
    if isinstance(result, (bool, int, float)):
        return float(result)
    if isinstance(result, dict):
        return float(result["score"])
    return float(result.score)


def example_store(value: Any) -> Any:
    return value._store if hasattr(value, "_store") else value


class DSPyStep(BaseModel):
    run_id: str
    experiment_slug: str
    workflow_version_id: Optional[str] = None
    index: str
    score: float
    label: str
    optimizer: DSPyOptimizer
    predictors: List[DSPyPredictor]
    examples: List[DSPyExample]
    llm_calls: List[DSPyLLMCall]
    timestamps: Timestamps


def _serialize_step(step: DSPyStep) -> bytes:
    """The step as the JSON object the platform stores, long strings truncated.

    The result is the exact bytes that go on the wire for this step, which is
    what `send_steps` measures batches by.
    """
    item = json.loads(json.dumps(step, cls=SerializableAndPydanticEncoder))
    item = truncate_object_recursively(
        item,
        max_string_length=5000,
        max_list_dict_length=-1,
    )
    return json.dumps(item).encode("utf-8")


class LangWatchDSPy:
    """LangWatch DSPy visualization tracker"""

    _instance: Optional["LangWatchDSPy"] = None
    experiment_slug: Optional[str] = None
    experiment_path: str = ""
    run_id: Optional[str] = None

    examples_buffer: List[DSPyExample] = []
    llm_calls_buffer: List[DSPyLLMCall] = []
    steps_buffer: List[DSPyStep] = []

    def __new__(cls):
        """
        Singleton Pattern. See https://python-patterns.guide/gang-of-four/singleton/
        """

        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def init(
        self,
        experiment: str,
        optimizer: Optional[Teleprompter] = None,
        run_id: Optional[str] = None,
        slug: Optional[str] = None,
        workflow_id: Optional[str] = None,
        workflow_version_id: Optional[str] = None,
        evaluator: Optional[Evaluate] = None,
    ):
        if langwatch.get_api_key() is None:
            print("API key was not detected, calling langwatch.login()...")
            langwatch.login()
            return

        try:
            with create_client(timeout=60) as client:
                response = client.post(
                    f"{langwatch.get_endpoint()}/api/v1/experiment/init",
                    headers=build_request_headers(langwatch.get_api_key() or ""),
                    json={
                        "experiment_slug": slug or experiment,
                        "experiment_type": "DSPY",
                        "experiment_name": experiment,
                        "workflow_id": workflow_id,
                    },
                )
        except Exception as e:
            raise Exception(f"Error initializing LangWatch experiment: {e}")
        if response.status_code == 401:
            langwatch.get_api_key()
            raise ValueError(
                "API key is not valid, please try to login again with langwatch.login()"
            )
        better_raise_for_status(response)

        if optimizer and evaluator:
            raise ValueError("You can only provide an optimizer or an evaluator, not both.")

        self.experiment_slug = slug or experiment
        random.seed()  # MIPRO meses up the global seed, so we need to reset it to random to get a new run_id
        self.run_id = run_id or generate_slug(3)
        self.workflow_version_id = workflow_version_id
        self.reset()

        self.patch_llms()
        if optimizer is not None:
            self.patch_optimizer(optimizer)
        elif evaluator is not None:
            self.patch_evaluator(evaluator)
        else:
            print(
                "No optimizer or evaluator provided, assuming custom optimizer tracking, make sure to call `track_metric` and `log_step` manually: https://docs.langwatch.ai/dspy-visualization/custom-optimizer"
            )

        result = response.json()
        self.experiment_path = result["path"]
        print(f"\n[LangWatch] Experiment initialized, run_id: {self.run_id}")
        print(
            f"[LangWatch] Open {langwatch.get_endpoint()}{self.experiment_path}?runIds={self.run_id} to track your DSPy training session live\n"
        )

    def patch_evaluator(self, evaluator: Evaluate):
        evaluator.__class__ = LangWatchTrackedEvaluate
        print(f"\n[LangWatch] `dspy.evaluate.Evaluate` object detected and patched for live tracking.")

    def patch_optimizer(self, optimizer: Teleprompter):
        METRIC_TRACKING_CLASSMAP = {
            BootstrapFewShot: LangWatchTrackedBootstrapFewShot,
            BootstrapFewShotWithRandomSearch: LangWatchTrackedBootstrapFewShotWithRandomSearch,
            COPRO: LangWatchTrackedCOPRO,
            MIPROv2: LangWatchTrackedMIPROv2,
            GEPA: LangWatchTrackedGEPA,
        }

        if optimizer.__class__ in METRIC_TRACKING_CLASSMAP:
            optimizer.__class__ = METRIC_TRACKING_CLASSMAP[optimizer.__class__]
            optimizer.patch()  # type: ignore
        else:
            supported = ", ".join(
                [f"{c.__name__}" for c in METRIC_TRACKING_CLASSMAP.keys()]
            )
            raise ValueError(
                f"Optimizer {optimizer.__class__.__name__} is not supported by LangWatch DSPy visualizer yet, only [{supported}] are supported, please open an issue: https://github.com/langwatch/langwatch/issues"
            )

    def reset(self):
        self.examples_buffer = []
        self.llm_calls_buffer = []
        self.steps_buffer = []

    def patch_llms(self):
        if not hasattr(dspy.LM, "_original_call"):
            dspy.LM._original_call = dspy.LM.__call__  # type: ignore

        this = self

        def patched_request(self, *args, **kwargs):
            classname = f"{self.__class__.__module__}.{self.__class__.__name__}"
            response = self._original_request(*args, **kwargs)
            this.llm_calls_buffer.append(
                DSPyLLMCall(__class__=classname, response=response)
            )
            return response

        def patched_call(self, *args, **kwargs):
            classname = f"{self.__class__.__module__}.{self.__class__.__name__}"
            outputs = self._original_call(*args, **kwargs)
            if len(self.history) > 0:
                entry = self.history[-1]
                lm_response = entry["response"]
                # dspy 3.5 keeps the `request` in the entry. Its response has no
                # litellm headers: a cache hit is the call with no usage, and it
                # repeats the cost of the call that filled the cache.
                is_dspy_3_5 = "request" in entry
                if is_dspy_3_5:
                    cached = not entry.get("usage")
                else:
                    cached = (
                        safe_get(lm_response, "_hidden_params", "additional_headers")
                        is None
                    )
                # Adapters get a `Response` back in dspy 3.5, not the list.
                output_list = outputs if isinstance(outputs, list) else entry["outputs"]

                llm_call = DSPyLLMCall(
                    __class__=classname,
                    model=self.model,
                )

                response = {}
                if len(output_list) == 1:
                    response["output"] = output_list[0]
                else:
                    response["outputs"] = output_list
                if "prompt" in entry:
                    response["prompt"] = entry["prompt"]
                if "messages" in entry:
                    response["messages"] = entry["messages"]
                if safe_get(lm_response, "model") is not None:
                    response["model"] = safe_get(lm_response, "model")
                if safe_get(lm_response, "choices") is not None:
                    response["choices"] = safe_get(lm_response, "choices")
                if cached:
                    response["cached"] = True
                llm_call["response"] = response

                if "usage" in entry:
                    if "prompt_tokens" in entry["usage"]:
                        llm_call["prompt_tokens"] = entry["usage"]["prompt_tokens"]
                    if "completion_tokens" in entry["usage"]:
                        llm_call["completion_tokens"] = entry["usage"][
                            "completion_tokens"
                        ]

                if "cost" in entry:
                    llm_call["cost"] = (
                        None if is_dspy_3_5 and cached else entry["cost"]
                    )

                this.llm_calls_buffer.append(llm_call)
            return outputs

        dspy.LM.__call__ = patched_call

    def track_metric(
        self,
        metric_fn: Callable[
            [Example, Prediction, Optional[List[Any]]], Union[bool, float]
        ],
    ):
        def wrapped(example, pred, trace=None):
            score = metric_fn(example, pred, trace=trace)  # type: ignore

            self.examples_buffer.append(
                DSPyExample(
                    example=example_store(example),
                    pred=example_store(pred),
                    score=metric_score(score),
                    trace=(
                        [DSPyTrace(input=t[1], pred=t[2]) for t in trace]
                        if trace
                        else None
                    ),
                )
            )

            return score

        return wrapped

    def log_step(
        self,
        *,
        optimizer: DSPyOptimizer,
        index: str,
        score: float,
        label: str,
        predictors: List[DSPyPredictor],
        examples: Optional[List[DSPyExample]] = None,
    ):
        """Send one step of the run.

        The step carries the examples buffered by the tracked metric since the
        previous step, unless `examples` is given, in which case those are sent
        and the buffer is discarded either way.

        Sending is best effort: a platform or network failure is logged and the
        step stays buffered for the next attempt, so telemetry can never fail
        an optimizer trial that already produced a real score.
        """
        step = DSPyStep(
            run_id=self.run_id or "unknown",
            experiment_slug=self.experiment_slug or "unknown",
            index=index,
            score=score,
            label=label,
            optimizer=optimizer,
            predictors=predictors,
            examples=self.examples_buffer if examples is None else examples,
            llm_calls=self.llm_calls_buffer,
            workflow_version_id=self.workflow_version_id,
            timestamps=Timestamps(created_at=int(time.time() * 1000)),
        )
        self.steps_buffer.append(step)
        self.examples_buffer = []
        self.llm_calls_buffer = []
        if len(self.steps_buffer) > MAX_BUFFERED_STEPS:
            dropped = len(self.steps_buffer) - MAX_BUFFERED_STEPS
            del self.steps_buffer[:dropped]
            logger.warning(
                "[LangWatch] Dropped %d oldest unsent step(s) to bound memory "
                "while the platform is unreachable.",
                dropped,
            )
        try:
            self.send_steps()
        except Exception as err:
            logger.warning(
                "[LangWatch] Could not log optimizer step %s (%s). The trial "
                "score is unaffected; %d step(s) stay buffered and will be "
                "retried with the next step.",
                index,
                err,
                len(self.steps_buffer),
            )

    def send_steps(self) -> None:
        """Post the buffered steps, oldest first, in bodies the platform accepts.
        A batch leaves the buffer once accepted; a transient failure keeps it.
        A batch no retry can fix (over the size limit, or refused with a
        non-transient 4xx) is dropped rather than block every later step."""
        while self.steps_buffer:
            count, body = self._first_batch()
            if count == 0:
                step = self.steps_buffer.pop(0)
                logger.warning(
                    "[LangWatch] Dropped optimizer step %s: its %d byte body is "
                    "over the platform's %d byte request limit.",
                    step.index,
                    len(body),
                    MAX_STEPS_BODY_BYTES,
                )
                continue
            try:
                self._post_steps(body)
            except httpx.HTTPStatusError as err:
                status = err.response.status_code
                if _is_transient_error(err) or not 400 <= status < 500:
                    raise
                refused = self.steps_buffer[:count]
                del self.steps_buffer[:count]
                logger.warning(
                    "[LangWatch] Dropped optimizer step(s) %s: the platform "
                    "refused them with %d, which no retry can fix.",
                    ", ".join(str(step.index) for step in refused),
                    status,
                )
                continue
            del self.steps_buffer[:count]

    def _first_batch(self) -> tuple[int, bytes]:
        """The longest run of buffered steps, from the oldest, whose JSON array
        body fits `MAX_STEPS_BODY_BYTES` — or, when even the oldest step alone
        does not, zero steps and that step's body."""
        items: List[bytes] = []
        size = len(b"[]")
        for step in self.steps_buffer:
            item = _serialize_step(step)
            needed = len(item) + (len(b",") if items else 0)
            if size + needed > MAX_STEPS_BODY_BYTES:
                if not items:
                    return 0, item
                break
            items.append(item)
            size += needed
        return len(items), b"[" + b",".join(items) + b"]"

    @_retry_on_transient
    def _post_steps(self, body: bytes) -> None:
        with create_client(timeout=60) as client:
            response = client.post(
                f"{langwatch.get_endpoint()}/api/v1/dspy/log_steps",
                headers={
                    **build_request_headers(langwatch.get_api_key() or ""),
                    "Content-Type": "application/json",
                },
                content=body,
            )
        better_raise_for_status(response)

    def tracer(self, trace: LangWatchTrace):
        return DSPyTracer(trace=trace)


# Create a singleton instance
langwatch_dspy = LangWatchDSPy()


def init(
    experiment: str,
    optimizer: Optional[Teleprompter] = None,
    run_id: Optional[str] = None,
    slug: Optional[str] = None,
    workflow_id: Optional[str] = None,
    workflow_version_id: Optional[str] = None,
    evaluator: Optional[Evaluate] = None,
):
    langwatch_dspy.init(
        experiment, optimizer, run_id, slug, workflow_id, workflow_version_id,
        evaluator=evaluator,
    )


def track_metric(
    metric_fn: Callable[[Example, Prediction, Optional[List[Any]]], Union[bool, float]],
):
    langwatch_dspy.track_metric(metric_fn)


class LangWatchTrackedBootstrapFewShot(BootstrapFewShot):
    last_step: int = 0
    last_round_idx: int = 0

    def patch(self):
        self.metric = langwatch_dspy.track_metric(self.metric)

    def _bootstrap_one_example(self, example, round_idx=0):
        self.last_round_idx = round_idx
        if round_idx != self.last_step and round_idx < self.max_rounds:
            self._log_step(round_idx)
        return super()._bootstrap_one_example(example, round_idx=round_idx)

    def _train(self):
        result = super()._train()
        final_predictors = [
            DSPyPredictor(name=name, predictor=predictor)
            for name, predictor in self.student.named_predictors()
        ]
        self._log_step(round_idx=self.last_round_idx + 1, predictors=final_predictors)
        return result

    def _log_step(self, round_idx: int, predictors: List[DSPyPredictor] = []):
        self.last_step = round_idx

        bootstrapped_demos_count = sum(
            [len(demos) for demos in self.name2traces.values()]
        )

        if len(predictors) == 0:
            student_ = self.student.deepcopy()
            for name, predictor in student_.named_predictors():
                augmented_demos = self.name2traces[name][: self.max_bootstrapped_demos]
                predictor.demos = augmented_demos
                predictors.append(DSPyPredictor(name=name, predictor=predictor))

        langwatch_dspy.log_step(
            optimizer=DSPyOptimizer(
                name=BootstrapFewShot.__name__,
                parameters={
                    "max_bootstrapped_demos": self.max_bootstrapped_demos,
                    "max_labeled_demos": self.max_labeled_demos,
                    "max_rounds": self.max_rounds,
                    "max_errors": self.max_errors,
                    "metric_threshold": self.metric_threshold,
                },
            ),
            index=str(round_idx),
            score=bootstrapped_demos_count,
            label="bootstrapped demos",
            predictors=predictors,
        )


class LangWatchTrackedBootstrapFewShotWithRandomSearch(
    BootstrapFewShotWithRandomSearch
):
    def patch(self):
        self.metric = langwatch_dspy.track_metric(self.metric)

    def compile(self, student, **kwargs):
        with self._patch_evaluate():
            return super().compile(student, **kwargs)

    @contextmanager
    def _patch_evaluate(self):
        original_evaluate_call = Evaluate.__call__
        step = 1

        this = self

        def patched_evaluate_call(self, program: dspy.Module, *args, **kwargs):
            nonlocal step

            result = original_evaluate_call(self, program, *args, **kwargs)

            langwatch_dspy.log_step(
                optimizer=DSPyOptimizer(
                    name=BootstrapFewShotWithRandomSearch.__name__,
                    parameters={
                        "max_num_samples": this.max_num_samples,
                        "max_labeled_demos": this.max_labeled_demos,
                        "max_rounds": this.max_rounds,
                        "num_candidate_sets": this.num_candidate_sets,
                        "num_threads": this.num_threads,
                        "max_errors": this.max_errors,
                        "stop_at_score": this.stop_at_score,
                        "metric_threshold": this.metric_threshold,
                    },
                ),
                index=str(step),
                score=result.score,
                label="score",
                predictors=[
                    DSPyPredictor(name=name, predictor=predictor)
                    for name, predictor in program.named_predictors()
                ],
            )

            step += 1

            return result

        Evaluate.__call__ = patched_evaluate_call

        try:
            yield
        finally:
            Evaluate.__call__ = original_evaluate_call


class LangWatchTrackedCOPRO(COPRO):
    def patch(self):
        self.metric = langwatch_dspy.track_metric(self.metric)

    def compile(self, student, **kwargs):
        with self._patch_logger_and_evaluate():
            return super().compile(student, **kwargs)

    @contextmanager
    def _patch_logger_and_evaluate(self):
        legacy_logger = True
        original_logger_info = None

        if hasattr(copro_optimizer, "logger"):
            legacy_logger = False
            original_logger_info = copro_optimizer.logger.info
        else:
            original_logger_info = dspy.logger.info

        original_evaluate_call = Evaluate.__call__
        step = None
        scores = []

        this = self

        def patched_logger_info(text, *args, **kwargs):
            nonlocal step, scores

            match = re.search(
                r"At Depth (\d+)/(\d+), Evaluating Prompt Candidate #(\d+)/(\d+) for Predictor (\d+) of (\d+)",
                text,
            )
            if match:
                depth, _, breadth, _, predictor, _ = match.groups()
                new_step = f"{depth}.{predictor}.{breadth}"
                if new_step != step:
                    step = new_step
                    scores = []
            return original_logger_info(text, *args, **kwargs)

        def patched_evaluate_call(self, program: dspy.Module, *args, **kwargs):
            nonlocal step
            if not step:
                raise ValueError(
                    "Step is not defined, please report it at https://github.com/langwatch/langwatch/issues"
                )

            step_ = step

            score: float = original_evaluate_call(self, program, *args, **kwargs)  # type: ignore

            scores.append(score)

            if max(scores) == score:
                langwatch_dspy.log_step(
                    optimizer=DSPyOptimizer(
                        name=COPRO.__name__,
                        parameters={
                            "breadth": this.breadth,
                            "depth": this.depth,
                            "init_temperature": this.init_temperature,
                        },
                    ),
                    index=step_,
                    score=score,
                    label="score",
                    predictors=[
                        DSPyPredictor(name=name, predictor=predictor)
                        for name, predictor in program.named_predictors()
                    ],
                )

            return score

        if legacy_logger:
            dspy.logger.info = patched_logger_info
        else:
            copro_optimizer.logger.info = patched_logger_info

        Evaluate.__call__ = patched_evaluate_call

        try:
            yield
        finally:
            if legacy_logger:
                dspy.logger.info = original_logger_info
            else:
                copro_optimizer.logger.info = original_logger_info
            Evaluate.__call__ = original_evaluate_call


class LangWatchTrackedMIPROv2(MIPROv2):
    def patch(self):
        self.metric = langwatch_dspy.track_metric(self.metric)

    def compile(self, student, **kwargs):
        with self._patch_print_and_evaluate():
            return super().compile(student, **kwargs)

    @contextmanager
    def _patch_print_and_evaluate(self):
        original_evaluate_call = Evaluate.__call__
        step = 0
        substep = 0
        scores = []

        this = self

        last_candidate_program: Optional[int] = None

        def patched_evaluate_call(self, program: dspy.Module, *args, **kwargs):
            nonlocal step, scores, substep, last_candidate_program

            if last_candidate_program != id(program):
                step += 1
                substep = 0
                scores = []
                last_candidate_program = id(program)

            step_ = str(step) if substep == 0 else f"{step}.{substep}"
            substep += 1

            result = original_evaluate_call(self, program, *args, **kwargs)  # type: ignore
            if isinstance(result, tuple):
                score: float = result[0]
            else:
                score: float = result

            scores.append(score)

            if max(scores) == score:
                langwatch_dspy.log_step(
                    optimizer=DSPyOptimizer(
                        name=MIPROv2.__name__,
                        parameters={
                            "num_candidates": (
                                this.num_candidates
                                if hasattr(this, "num_candidates")
                                else this.n if hasattr(this, "n") else None
                            ),
                            "init_temperature": this.init_temperature,
                        },
                    ),
                    index=step_,
                    score=score,
                    label="score",
                    predictors=[
                        DSPyPredictor(name=name, predictor=predictor)
                        for name, predictor in program.named_predictors()
                    ],
                )

            return result

        Evaluate.__call__ = patched_evaluate_call

        try:
            yield
        finally:
            Evaluate.__call__ = original_evaluate_call


class LangWatchTrackedGEPA(GEPA):
    """GEPA with every validation pass logged as a step.

    GEPA reports through the `gepa` callback protocol: `on_valset_evaluated`
    fires for the seed program and for every candidate that reaches a full
    validation pass, with the candidate's instructions, the average score and
    the score and output of each validation example. The step index is the
    candidate index GEPA assigned, so the seed is step 0.
    """

    def patch(self):
        self.metric_fn = self._track_metric(self.metric_fn)

    def compile(self, student, **kwargs):
        valset = kwargs.get("valset") or kwargs.get("trainset") or []
        with self._patch_callbacks(student=student, valset=list(valset)):
            return super().compile(student, **kwargs)

    def _track_metric(self, metric_fn: Callable) -> Callable:
        """Buffer the example and the score of every evaluation.

        GEPA calls the metric with (gold, pred, trace, pred_name, pred_trace)
        and reads the `feedback` of the returned Prediction, so the result is
        passed through untouched. A call with a `pred_name` asks for feedback
        on an example the evaluation already scored, so it is not buffered.
        """

        def wrapped(gold, pred, trace=None, pred_name=None, pred_trace=None, *args, **kwargs):
            result = metric_fn(gold, pred, trace, pred_name, pred_trace, *args, **kwargs)

            if pred_name is None:
                langwatch_dspy.examples_buffer.append(
                    DSPyExample(
                        example=example_store(gold),
                        pred=example_store(pred),
                        score=metric_score(result),
                        trace=None,
                    )
                )

            return result

        return wrapped

    @contextmanager
    def _patch_callbacks(self, *, student: dspy.Module, valset: List[Example]):
        original_gepa_kwargs = self.gepa_kwargs
        callbacks = list(original_gepa_kwargs.get("callbacks") or [])
        callbacks.append(
            LangWatchGEPACallback(optimizer=self, student=student, valset=valset)
        )
        self.gepa_kwargs = {**original_gepa_kwargs, "callbacks": callbacks}

        try:
            yield
        finally:
            self.gepa_kwargs = original_gepa_kwargs

    def parameters(self) -> dict:
        return {
            "max_metric_calls": self.max_metric_calls,
            "reflection_minibatch_size": self.reflection_minibatch_size,
            "candidate_selection_strategy": self.candidate_selection_strategy,
            "use_merge": self.use_merge,
            "num_threads": self.num_threads,
            "reflection_lm": (
                self.reflection_lm.model
                if isinstance(self.reflection_lm, dspy.LM)
                else None
            ),
        }


class LangWatchGEPACallback:
    """The `gepa` callback that turns a validation pass into a step."""

    def __init__(
        self,
        *,
        optimizer: LangWatchTrackedGEPA,
        student: dspy.Module,
        valset: List[Example],
    ):
        self.optimizer = optimizer
        self.student = student
        self.valset = valset

    def on_optimization_end(self, event: OptimizationEndEvent) -> None:
        """Send the steps a failed post left behind, once the run is over.

        This is the last chance for those steps, so the flush keeps trying for
        a few minutes before giving up and saying how many were lost.
        """
        if not langwatch_dspy.steps_buffer:
            return
        try:
            self.flush_steps()
        except Exception as e:
            print(
                f"[LangWatch] {len(langwatch_dspy.steps_buffer)} step(s) of run {langwatch_dspy.run_id} could not be sent: {e}"
            )

    @retry(tries=4, delay=15, backoff=2)
    def flush_steps(self) -> None:
        langwatch_dspy.send_steps()

    def on_valset_evaluated(self, event: ValsetEvaluatedEvent) -> None:
        langwatch_dspy.log_step(
            optimizer=DSPyOptimizer(
                name=GEPA.__name__, parameters=self.optimizer.parameters()
            ),
            index=str(event["candidate_idx"]),
            score=float(event["average_score"]),
            label="score",
            predictors=self.candidate_predictors(event["candidate"]),
            examples=self.candidate_examples(event),
        )

    def candidate_predictors(self, candidate: dict) -> List[DSPyPredictor]:
        """The program's predictors with the candidate's instructions.

        A GEPA candidate maps predictor name to instructions text; the
        predictor itself, with its signature fields and demos, comes from the
        student, so the step shows the same shape as the other optimizers.
        """
        predictors = []
        for name, predictor in self.student.named_predictors():
            candidate_predictor = predictor.deepcopy()
            if name in candidate:
                candidate_predictor.signature = predictor.signature.with_instructions(
                    candidate[name]
                )
            predictors.append(DSPyPredictor(name=name, predictor=candidate_predictor))
        return predictors

    def candidate_examples(
        self, event: ValsetEvaluatedEvent
    ) -> Optional[List[DSPyExample]]:
        """The validation results of the candidate, one per example.

        GEPA reports no outputs for the seed program, and by then the metric
        buffer holds exactly the seed's validation pass, so None lets
        `log_step` take the buffer. For every other candidate the buffer also
        holds the minibatch evaluations that led to it, so the step is built
        from the event instead.
        """
        outputs = event.get("outputs_by_val_id")
        if not outputs:
            return None

        examples = []
        for val_id, score in event["scores_by_val_id"].items():
            example = (
                self.valset[val_id]
                if isinstance(val_id, int) and val_id < len(self.valset)
                else val_id
            )
            examples.append(
                DSPyExample(
                    example=example_store(example),
                    pred=example_store(outputs.get(val_id)),
                    score=float(score),
                    trace=None,
                )
            )
        return examples


class LangWatchTrackedEvaluate(Evaluate):
    @with_callbacks
    def __call__(self, program: dspy.Module, metric: Optional[Callable] = None, **kwargs):
        lw_dspy = langwatch_dspy

        metric_to_use = metric if metric is not None else self.metric
        if not metric_to_use:
            raise ValueError("Evaluation metric must be provided either during Evaluate initialization or during call.")

        wrapped_metric = lw_dspy.track_metric(metric_to_use)

        # Call the original evaluation logic with the wrapped metric.
        # We need to make sure we pass the wrapped metric to the super call.
        kwargs_for_super = kwargs.copy()
        kwargs_for_super["metric"] = wrapped_metric
        result = super().__call__(program, **kwargs_for_super)

        score = result[0] if isinstance(result, tuple) else result

        if lw_dspy.run_id:
            lw_dspy.log_step(
                optimizer=DSPyOptimizer(name="Evaluate", parameters={}),
                index="0",
                score=float(score),
                label="score",
                predictors=[
                    DSPyPredictor(name=name, predictor=predictor)
                    for name, predictor in program.named_predictors()
                ],
            )

        return result


# === Tracer ===#


class DSPyTracer:
    def __init__(self, trace: LangWatchTrace):
        self.trace = trace

        if not hasattr(dspy.Module, "__original_call__"):
            dspy.Module.__original_call__ = dspy.Module.__call__  # type: ignore
            dspy.Module.__call__ = self.patched_module_call()

        language_model_classes = dspy.LM.__subclasses__()
        for lm in language_model_classes:
            if not hasattr(lm, "__original_basic_request__") and hasattr(
                lm, "basic_request"
            ):
                lm.__original_basic_request__ = lm.basic_request  # type: ignore
                lm.basic_request = self.patched_legacy_language_model_request()  # type: ignore

        if not hasattr(dspy.LM, "__original_call__"):
            dspy.LM.__original_call__ = dspy.LM.__call__  # type: ignore
            dspy.LM.__call__ = self.patched_language_model_call()

        patching_retrieve = False
        if not hasattr(dspy.Retrieve, "__original_forward__"):
            dspy.Retrieve.__original_forward__ = dspy.Retrieve.forward  # type: ignore
            patching_retrieve = True

        retrieve_classes = dspy.Retrieve.__subclasses__()
        for retrieve in retrieve_classes:
            if not hasattr(retrieve, "__original_forward__"):
                retrieve.__original_forward__ = retrieve.forward  # type: ignore
                retrieve.forward = self.patched_retrieve_forward(cls=retrieve)

        if patching_retrieve:
            dspy.Retrieve.forward = self.patched_retrieve_forward(cls=dspy.Retrieve)

    def safe_get_current_span(self):
        try:
            return langwatch.get_current_span()
        except:
            return None

    def patched_module_call(self):
        self_ = self

        @langwatch.span(ignore_missing_trace_warning=True, type="module", capture_output=False)
        def __call__(self: dspy.Module, *args, **kwargs):
            span = self_.safe_get_current_span()
            signature = (
                self.__getattribute__("signature")
                if hasattr(self, "signature")
                else None
            )

            if span and signature and hasattr(signature, "__name__"):
                span.update(name=f"{self.__class__.__name__}({signature.__name__})")
            elif span:
                span.update(name=f"{self.__class__.__name__}.forward")

            prediction = self.__class__.__original_call__(self, *args, **kwargs)  # type: ignore

            if span and isinstance(prediction, dspy.Prediction):
                span.update(output=prediction._store)  # type: ignore
            elif span:
                span.update(output=prediction)  # type: ignore

            return prediction

        return __call__

    def patched_language_model_call(self):
        self_ = self

        @langwatch.span(ignore_missing_trace_warning=True, type="llm", capture_output=False)
        def call(self: dspy.LM, prompt=None, messages=None, **kwargs):
            all_kwargs = self.kwargs | kwargs
            model = self.model
            span_params = {}
            params = [
                "frequency_penalty",
                "logit_bias",
                "logprobs",
                "top_logprobs",
                "max_tokens",
                "n",
                "presence_penalty",
                "seed",
                "stop",
                "stream",
                "temperature",
                "top_p",
                "tools",
                "tool_choice",
                "parallel_tool_calls",
                "functions",
                "user",
                "response_format",
                "reasoning_effort",
            ]
            for param in params:
                if all_kwargs.get(param):
                    span_params[param] = all_kwargs.get(param, None)

            span = self_.safe_get_current_span()
            if span:
                span.update(
                    name=model,
                    model=model,
                    input=(
                        messages if messages else [{"role": "user", "content": prompt}]
                    ),
                    params=span_params,
                )

            # Both go by name. DSPy made `prompt` and `messages` keyword-only
            # and put positional arguments into `*items`, so `(self, prompt,
            # messages)` sent two items and the call ended with a TypeError
            # about legacy BaseLM calls. By name the call reads the same on
            # every version in the supported range. DSPy 3.5 refuses `messages`,
            # so it goes only when the caller gave it.
            if messages is not None:
                kwargs["messages"] = messages
            result = self.__class__.__original_call__(self, prompt=prompt, **kwargs)  # type: ignore

            history = self.history[-1] if len(self.history) > 0 else None

            # Adapters send a `Request` and get a `Response` in DSPy 3.5. The
            # history entry holds both as plain messages.
            output = result
            if history and not isinstance(result, list):
                output = [
                    {"role": "assistant", "content": item}
                    if isinstance(item, str)
                    else item
                    for item in history["outputs"]
                ]
                if span:
                    span.update(input=history["messages"])

            if span:
                # Capture full message from history (includes reasoning_content) instead of just result
                choices = safe_get(history, "response", "choices")

                if choices and len(choices) > 0:
                    messages_output = []
                    for choice in choices:
                        msg = safe_get(choice, "message")
                        if msg is not None:
                            # Convert Pydantic model to dict if needed
                            if hasattr(msg, "model_dump"):
                                msg = msg.model_dump(exclude_unset=True)
                            elif hasattr(msg, "dict"):
                                msg = msg.dict(exclude_unset=True)
                            messages_output.append(msg)
                    if messages_output:
                        span.update(output=messages_output)
                    else:
                        span.update(output=output)
                else:
                    span.update(output=output)

            completion_tokens = safe_get(history, "usage", "completion_tokens")
            prompt_tokens = safe_get(history, "usage", "prompt_tokens")
            if span and completion_tokens is not None and prompt_tokens is not None:
                metrics = {
                    "completion_tokens": completion_tokens,
                    "prompt_tokens": prompt_tokens,
                }
                # Capture reasoning_tokens if available
                reasoning_tokens = safe_get(
                    history, "usage", "completion_tokens_details", "reasoning_tokens"
                )
                if reasoning_tokens is not None:
                    metrics["reasoning_tokens"] = reasoning_tokens
                span.update(metrics=metrics)

            return result

        return call

    def patched_legacy_language_model_request(self):
        self_ = self

        @langwatch.span(ignore_missing_trace_warning=True, type="llm", capture_output=False)
        def basic_request(self: dspy.LM, prompt, **kwargs):
            all_kwargs = self.kwargs | kwargs
            model = all_kwargs.get("model", None)
            temperature = all_kwargs.get("temperature", None)

            span = self_.safe_get_current_span()
            if span:
                span.update(
                    name=self.__class__.__name__,
                    model=model,
                    input=prompt,
                    params=({"temperature": temperature} if temperature else None),
                )

            result = self.__class__.__original_basic_request__(self, prompt, **kwargs)  # type: ignore

            # Capture full messages from choices (includes reasoning_content)
            choices = safe_get(result, "choices")
            if span and choices and len(choices) > 0:
                messages_output = []
                for choice in choices:
                    msg = safe_get(choice, "message")
                    if msg is not None:
                        # Convert Pydantic model to dict if needed
                        if hasattr(msg, "model_dump"):
                            msg = msg.model_dump(exclude_unset=True)
                        elif hasattr(msg, "dict"):
                            msg = msg.dict(exclude_unset=True)
                        messages_output.append(msg)
                if messages_output:
                    span.update(output=messages_output)

            completion_tokens = safe_get(result, "usage", "completion_tokens")
            prompt_tokens = safe_get(result, "usage", "prompt_tokens")
            if span and completion_tokens is not None and prompt_tokens is not None:
                metrics = {
                    "completion_tokens": completion_tokens,
                    "prompt_tokens": prompt_tokens,
                }
                # Capture reasoning_tokens if available
                reasoning_tokens = safe_get(
                    result, "usage", "completion_tokens_details", "reasoning_tokens"
                )
                if reasoning_tokens is not None:
                    metrics["reasoning_tokens"] = reasoning_tokens
                span.update(metrics=metrics)

            return result

        return basic_request

    def patched_retrieve_forward(self, cls: Type[dspy.Retrieve]):
        self_ = self

        def forward(self: dspy.Retrieve, *args, **kwargs):
            # Prevent duplicate instrumentation
            if self.__class__ is not cls and getattr(
                cls, "forward", None
            ) is not getattr(dspy.Retrieve, "forward", None):
                return self.__class__.__original_forward__(self, *args, **kwargs)  # type: ignore

            @langwatch.span(ignore_missing_trace_warning=True, type="rag", capture_output=False)
            def forward(self, *args, **kwargs):
                result = self.__class__.__original_forward__(self, *args, **kwargs)  # type: ignore

                span = self_.safe_get_current_span()

                passages = result
                try:
                    passages = (
                        result
                        if isinstance(result, list)
                        else result.get("passages", None)
                    )
                except:
                    warnings.warn(
                        f"LangWatch DSPy tracing: passages could not be extracted from the result for {self.__class__.__name__}, please report it at https://github.com/langwatch/langwatch/issues"
                    )
                if span and passages and type(passages) == list:
                    span.update(contexts=passages)

                if span and isinstance(result, dspy.Prediction):
                    span.update(output=result._store)  # type: ignore
                elif span:
                    span.update(output=result)

                return result

            return forward(self, *args, **kwargs)

        return forward
