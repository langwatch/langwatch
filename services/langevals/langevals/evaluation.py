from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, as_completed, wait
from typing import Optional
from langevals_core.base_evaluator import (
    BaseEvaluator,
    BatchEvaluationResult,
    EvaluationResult,
    EvaluatorEntry,
)
import pandas as pd
from pydantic import BaseModel

from langevals.utils import get_evaluator_definitions


class GenericEvaluatorEntry(EvaluatorEntry):
    input: Optional[str] = None
    output: Optional[str] = None
    contexts: Optional[list[str]] = None
    expected_output: Optional[str] = None


class EvaluationResultSet(BaseModel):
    entries: list[EvaluatorEntry]
    evaluators: list[BaseEvaluator]
    results: list[BatchEvaluationResult]

    def to_list(self):
        result = {}
        for i, evaluator in enumerate(self.evaluators):
            evaluator_definitions = get_evaluator_definitions(evaluator)
            result[evaluator_definitions.evaluator_name] = [
                result.model_dump() for result in self.results[i]
            ]

        return result

    def to_pandas(self):
        records = {}
        for entry in self.entries:
            for key in entry.model_dump().keys():
                records[key] = []

        entry_keys = list(records.keys())
        for entry in self.entries:
            dumped = entry.model_dump()
            for key in entry_keys:
                records[key].append(dumped.get(key, None))

        rows = len(self.entries)
        value_keys = ["passed", "score", "label"]
        written = set()
        for i, evaluator in enumerate(self.evaluators):
            evaluator_definitions = get_evaluator_definitions(evaluator)
            if evaluator_definitions.evaluator_name in written:
                # Two configurations of the same evaluator would write the same columns, and one set of values
                # would be lost without a word. Refuse before any of it is in the frame (#10645 review).
                raise ValueError(
                    f"Two evaluators are named {evaluator_definitions.evaluator_name!r}, so their results would share the same columns. Give one of them a different name, or export them one at a time."
                )
            written.add(evaluator_definitions.evaluator_name)
            results = [result.model_dump() for result in self.results[i]]
            # Which columns this evaluator writes is read from every result before any value is written: a key that
            # first appears in the middle of the batch must still have a value for the rows before it, or the columns
            # come out at different lengths and pandas refuses the frame (#10645).
            present_keys = [
                key for key in value_keys if any(r.get(key, None) is not None for r in results)
            ]
            for key in present_keys:
                column = f"{evaluator_definitions.evaluator_name}_{key}"
                values = []
                for j in range(rows):
                    result = results[j] if j < len(results) else {}
                    status = result.get("status", None)
                    # A row the evaluator skipped or failed keeps its status, as to_list() reports it.
                    values.append(status if status != "processed" else result.get(key, None))
                records[column] = values

            details_column = f"{evaluator_definitions.evaluator_name}_details"
            if any(r.get("details", None) is not None for r in results):
                records[details_column] = [
                    results[j].get("details", None) if j < len(results) else None
                    for j in range(rows)
                ]

        df = pd.DataFrame(records)
        df = df.dropna(axis=1, how="all")

        return df


# TODO: docs, and auto-generated docs from evaluators
def evaluate(
    entries: pd.DataFrame,
    evaluators: list[BaseEvaluator],
    max_evaluations_in_parallel: int = 50,
    max_evaluators_in_parallel: int = 5,
) -> EvaluationResultSet:
    entries_ = _pandas_to_generic_entries(entries)
    result_set: list[BatchEvaluationResult] = [[]] * len(evaluators)

    child_executor: Optional[ThreadPoolExecutor] = None

    def set_child_executor(executor: ThreadPoolExecutor):
        nonlocal child_executor
        child_executor = executor

    # TODO: make this more cancellable, copy dspy's evaluate sigint cancellation implementation
    with ThreadPoolExecutor(max_workers=max_evaluators_in_parallel) as executor:
        future_to_index = {
            executor.submit(
                evaluator.evaluate_batch,
                entries_,
                max_evaluations_in_parallel=max_evaluations_in_parallel,
                _executor_ref=set_child_executor,
            ): idx
            for idx, evaluator in enumerate(evaluators)
        }

        not_done = list(future_to_index.keys())
        try:
            while not_done:
                done, not_done = wait(
                    not_done, timeout=0.1, return_when=FIRST_COMPLETED
                )
                for future in done:
                    idx = future_to_index[future]
                    result_set[idx] = future.result()
        except KeyboardInterrupt:
            executor.shutdown(wait=False, cancel_futures=True)
            if child_executor is not None:
                child_executor.__setattr__("interrupted", True)
            raise

    return EvaluationResultSet(
        entries=entries_, evaluators=evaluators, results=result_set
    )


def _pandas_to_generic_entries(entries: pd.DataFrame) -> list[EvaluatorEntry]:
    return [GenericEvaluatorEntry(**entry.to_dict()) for _, entry in entries.iterrows()]
