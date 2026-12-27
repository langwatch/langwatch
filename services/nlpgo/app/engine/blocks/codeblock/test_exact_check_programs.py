"""
The programs that need a library, run on the versions the sandbox pins (ADR-287). A verdict that
differs from the recorded one means a pin moved and saved checks would answer differently.
`modules/evaluator/contract/src/__tests__/exact-checks.unit.test.ts` checks the same programs are
the ones written from the settings, and runs those that need no library.
"""

import inspect
import json
import random
import time
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parents[6] / "modules/evaluator/contract/src/__tests__/fixtures"


def recorded(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def named(cases):
    return pytest.mark.parametrize("case", cases, ids=[case["name"] for case in cases])


def run(program, data):
    scope = {}
    exec(compile(program, "<program>", "exec"), scope)
    check = scope["Code"]()
    fields = inspect.signature(check.__call__).parameters
    try:
        answer = check(**{name: data.get(name, "") for name in fields})
    except Exception as error:
        return {"status": "error", "details": str(error)}
    return {"status": "processed", **{k: v for k, v in answer.items() if v is not None}}


CONTEXT_PROGRAMS = recorded("context-check-programs.json")


@named([case for case in recorded("exact-check-verdicts.json") if "program" in case])
def test_a_program_that_needs_a_library_gives_the_recorded_verdict(case):
    assert run(case["program"], case["data"]) == case["langevals"]


@named(recorded("context-check-verdicts.json"))
def test_a_context_check_program_gives_the_recorded_verdict(case):
    distance = case["settings"].get("distance_measure", "levenshtein")
    program = CONTEXT_PROGRAMS[f"{case['evaluatorType']} {distance}"]

    assert run(program, case["data"]) == case["langevals"]


# @scenario "Long contexts are judged within a guardrail's time"
@pytest.mark.parametrize("name", CONTEXT_PROGRAMS)
def test_long_contexts_are_judged_well_within_a_guardrails_ten_seconds(name):
    draw = random.Random(287)
    words = ["".join(draw.choices("abcdefghijklmnopqrstuvwxyz", k=6)) for _ in range(2000)]
    # 200 pairs of 20,000 characters, none of them close, so no pair is spared.
    texts = [" ".join(draw.choices(words, k=2857)) for _ in range(30)]

    started = time.perf_counter()
    verdict = run(
        CONTEXT_PROGRAMS[name], {"contexts": texts[:20], "expected_contexts": texts[20:]}
    )

    assert verdict["status"] == "processed"
    assert time.perf_counter() - started < 8
