"""
The context checks run on LangWatch's code engine, each as a program written from its settings
(ADR-287). This test keeps the recorded verdicts true: the real evaluators give each one. The
programs run against the same record in modules/evaluator/contract/src/__tests__.
"""

import json
from pathlib import Path

import pytest

from langevals_ragas.context_f1 import (
    RagasContextF1Entry,
    RagasContextF1Evaluator,
    RagasContextF1Settings,
)
from langevals_ragas.context_precision import (
    RagasContextPrecisionEntry,
    RagasContextPrecisionEvaluator,
    RagasContextPrecisionSettings,
)
from langevals_ragas.context_recall import (
    RagasContextRecallEntry,
    RagasContextRecallEvaluator,
    RagasContextRecallSettings,
)

EVALUATORS = {
    "ragas/context_precision": (
        RagasContextPrecisionEvaluator,
        RagasContextPrecisionSettings,
        RagasContextPrecisionEntry,
    ),
    "ragas/context_recall": (
        RagasContextRecallEvaluator,
        RagasContextRecallSettings,
        RagasContextRecallEntry,
    ),
    "ragas/context_f1": (
        RagasContextF1Evaluator,
        RagasContextF1Settings,
        RagasContextF1Entry,
    ),
}

RECORDED = (
    Path(__file__).parents[5]
    / "modules/evaluator/contract/src/__tests__/fixtures/context-check-verdicts.json"
)
CASES = json.loads(RECORDED.read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_langevals_gives_the_recorded_verdict(case):
    evaluator, settings, entry = EVALUATORS[case["evaluatorType"]]

    [result] = evaluator(settings=settings(**case["settings"])).evaluate_batch(
        [entry(**case["data"])]
    )

    verdict = result.model_dump(
        include={"status", "score", "passed", "details"}, exclude_none=True
    )
    assert verdict == case["langevals"]
