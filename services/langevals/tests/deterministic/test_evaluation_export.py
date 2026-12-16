"""Offline regression coverage for result-to-DataFrame alignment."""

import pandas as pd
import pytest
from langevals import evaluate
from langevals.evaluation import EvaluationResultSet, GenericEvaluatorEntry
from langevals_core.base_evaluator import (
    EvaluationResult,
    EvaluationResultError,
    EvaluationResultSkipped,
    SingleEvaluationResult,
)
from langevals_langevals.valid_format import ValidFormatEvaluator


# @scenario "Export preserves rows when a skipped entry precedes a scored entry"
@pytest.mark.parametrize("skipped_first", [True, False])
def test_export_preserves_skipped_and_scored_rows(skipped_first: bool) -> None:
    outputs = ["", '{"ok":true}'] if skipped_first else ['{"ok":true}', ""]
    result = evaluate(
        pd.DataFrame({"output": outputs}),
        [ValidFormatEvaluator()],
        max_evaluations_in_parallel=1,
        max_evaluators_in_parallel=1,
    )

    expected = pd.DataFrame(
        {
            "output": outputs,
            "valid_format_score": [
                "skipped" if not value else 1.0 for value in outputs
            ],
            "valid_format_passed": [
                "skipped" if not value else True for value in outputs
            ],
            "valid_format_details": [
                "Output is empty" if not value else None for value in outputs
            ],
        }
    )
    pd.testing.assert_frame_equal(
        result.to_pandas().sort_index(axis=1), expected.sort_index(axis=1)
    )


# @scenario "Export aligns verdict fields that first appear after another result"
@pytest.mark.parametrize(
    "first",
    [
        EvaluationResultSkipped(details="Empty output"),
        EvaluationResultError(
            error_type="ProviderError", details="Unavailable", traceback=[]
        ),
        EvaluationResult(),
    ],
    ids=["skipped", "error", "processed-without-verdict"],
)
def test_export_aligns_late_verdict_fields(first: SingleEvaluationResult) -> None:
    result = EvaluationResultSet(
        entries=[
            GenericEvaluatorEntry(output="first"),
            GenericEvaluatorEntry(output="second"),
        ],
        evaluators=[ValidFormatEvaluator()],
        results=[[first, EvaluationResult(score=0, passed=False, label="")]],
    )
    first_value = first.status if first.status != "processed" else None
    expected = pd.DataFrame(
        {
            "output": ["first", "second"],
            "valid_format_score": [first_value, 0.0],
            "valid_format_passed": [first_value, False],
            "valid_format_label": [first_value, ""],
            "valid_format_details": [first.details, None],
        }
    ).dropna(axis=1, how="all")

    pd.testing.assert_frame_equal(
        result.to_pandas().sort_index(axis=1), expected.sort_index(axis=1)
    )


# @scenario "Export omits verdict columns when no result has a verdict"
@pytest.mark.parametrize("first", [EvaluationResultSkipped(), EvaluationResult()])
def test_export_omits_absent_verdict_fields(first: SingleEvaluationResult) -> None:
    result = EvaluationResultSet(
        entries=[
            GenericEvaluatorEntry(output="first"),
            GenericEvaluatorEntry(output="second"),
        ],
        evaluators=[ValidFormatEvaluator()],
        results=[[first, EvaluationResult()]],
    )

    pd.testing.assert_frame_equal(
        result.to_pandas(), pd.DataFrame({"output": ["first", "second"]})
    )
