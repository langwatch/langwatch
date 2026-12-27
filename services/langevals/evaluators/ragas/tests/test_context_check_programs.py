"""
The context checks run on LangWatch's code engine, each as a program written from its settings
(ADR-287). These tests keep the recorded verdicts true: the real evaluators give each one, and so
does the recorded program. The programs are written in
modules/evaluator/contract/src/exact-checks.contexts.python.ts, whose own test compares them.
"""

import json
import random
import time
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

FIXTURES = Path(__file__).parents[5] / "modules/evaluator/contract/src/__tests__/fixtures"


def recorded(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


CASES = recorded("context-check-verdicts.json")
PROGRAMS = recorded("context-check-programs.json")
each_case = pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])


def run(program, data):
    scope = {}
    exec(compile(program, "<program>", "exec"), scope)
    answer = scope["Code"]()(**data)
    return {
        "status": "processed",
        **{name: value for name, value in answer.items() if value is not None},
    }


@each_case
def test_langevals_gives_the_recorded_verdict(case):
    evaluator, settings, entry = EVALUATORS[case["evaluatorType"]]

    [result] = evaluator(settings=settings(**case["settings"])).evaluate_batch(
        [entry(**case["data"])]
    )

    verdict = result.model_dump(
        include={"status", "score", "passed", "details"}, exclude_none=True
    )
    assert verdict == case["langevals"]


@each_case
def test_the_recorded_program_gives_the_recorded_verdict(case):
    distance = case["settings"].get("distance_measure", "levenshtein")

    assert run(PROGRAMS[f"{case['evaluatorType']} {distance}"], case["data"]) == case["langevals"]


# @scenario "Long contexts are judged within a guardrail's time"
@pytest.mark.parametrize("name", PROGRAMS)
def test_long_contexts_are_judged_well_within_a_guardrails_ten_seconds(name):
    draw = random.Random(287)
    words = ["".join(draw.choices("abcdefghijklmnopqrstuvwxyz", k=6)) for _ in range(2000)]
    # 200 pairs of 20,000 characters, none of them close, so no pair is spared.
    texts = [" ".join(draw.choices(words, k=2857)) for _ in range(30)]

    started = time.perf_counter()
    verdict = run(PROGRAMS[name], {"contexts": texts[:20], "expected_contexts": texts[20:]})

    assert verdict["status"] == "processed"
    assert time.perf_counter() - started < 8
