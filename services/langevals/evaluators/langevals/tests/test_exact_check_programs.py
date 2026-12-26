"""
The exact checks run on LangWatch's code engine, each as a program written from its settings
(ADR-287). These tests keep the recorded verdicts true: langevals gives each one, and each recorded
program that needs a library gives it too. The programs are written in
modules/evaluator/contract/src/exact-checks.python.ts, whose own test runs the other ones.
"""

import inspect
import json
from pathlib import Path

import pytest

from langevals_langevals.basic import (
    CustomBasicEntry,
    CustomBasicEvaluator,
    CustomBasicSettings,
)
from langevals_langevals.competitor_blocklist import (
    CompetitorBlocklistEntry,
    CompetitorBlocklistEvaluator,
    CompetitorBlocklistSettings,
)
from langevals_langevals.exact_match import (
    ExactMatchEntry,
    ExactMatchEvaluator,
    ExactMatchSettings,
)
from langevals_langevals.valid_format import (
    ValidFormatEntry,
    ValidFormatEvaluator,
    ValidFormatSettings,
)

EVALUATORS = {
    "langevals/exact_match": (ExactMatchEvaluator, ExactMatchSettings, ExactMatchEntry),
    "langevals/basic": (CustomBasicEvaluator, CustomBasicSettings, CustomBasicEntry),
    "langevals/competitor_blocklist": (
        CompetitorBlocklistEvaluator,
        CompetitorBlocklistSettings,
        CompetitorBlocklistEntry,
    ),
    "langevals/valid_format": (ValidFormatEvaluator, ValidFormatSettings, ValidFormatEntry),
}

RECORDED = (
    Path(__file__).parents[5]
    / "modules/evaluator/contract/src/__tests__/fixtures/exact-check-verdicts.json"
)
CASES = json.loads(RECORDED.read_text(encoding="utf-8"))
WITH_PROGRAM = [case for case in CASES if "program" in case]


def named(cases):
    return pytest.mark.parametrize("case", cases, ids=[case["name"] for case in cases])


@named(CASES)
def test_langevals_gives_the_recorded_verdict(case):
    evaluator, settings, entry = EVALUATORS[case["evaluatorType"]]

    [result] = evaluator(settings=settings(**case["settings"])).evaluate_batch(
        [entry(**case["data"])]
    )

    verdict = result.model_dump(
        include={"status", "score", "passed", "details"}, exclude_none=True
    )
    assert verdict == case["langevals"]


@named(WITH_PROGRAM)
def test_the_recorded_program_gives_the_recorded_verdict(case):
    scope = {}
    exec(compile(case["program"], "<program>", "exec"), scope)
    check = scope["Code"]()
    fields = inspect.signature(check.__call__).parameters

    try:
        answer = check(**{name: case["data"].get(name, "") for name in fields})
        verdict = {
            "status": "processed",
            **{name: value for name, value in answer.items() if value is not None},
        }
    except Exception as error:
        verdict = {"status": "error", "details": str(error)}

    assert verdict == case["langevals"]
