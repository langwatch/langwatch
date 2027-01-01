from langevals_langevals.competitor_blocklist import (
    CompetitorBlocklistEvaluator,
    CompetitorBlocklistResult,
    CompetitorBlocklistSettings,
)
import langevals
import pandas as pd
import pytest

from langevals.evaluation import EvaluationResultSet, _pandas_to_generic_entries


def test_run_simple_evaluation():
    # TODO: validate the dataframe structure when running the evaluation
    entries = pd.DataFrame(
        {
            "input": ["hello", "how are you?", "what is your name?"],
            "output": ["hi", "I am a chatbot, no feelings", "My name is Bob"],
        }
    )

    results = langevals.evaluate(
        entries,
        [
            CompetitorBlocklistEvaluator(
                settings=CompetitorBlocklistSettings(competitors=["Bob"])
            ),
        ],
    )

    assert results.results == [
        [
            CompetitorBlocklistResult(score=0, passed=True),
            CompetitorBlocklistResult(score=0, passed=True),
            CompetitorBlocklistResult(
                score=1, passed=False, details="Competitors mentioned: Bob"
            ),
        ],
    ]

    assert results.to_list() == {
        "competitor_blocklist": [
            {
                "status": "processed",
                "score": 0.0,
                "passed": True,
                "label": None,
                "details": None,
                "cost": None,
            },
            {
                "status": "processed",
                "score": 0.0,
                "passed": True,
                "label": None,
                "details": None,
                "cost": None,
            },
            {
                "status": "processed",
                "score": 1.0,
                "passed": False,
                "label": None,
                "details": "Competitors mentioned: Bob",
                "cost": None,
            },
        ],
    }

    assert (
        results.to_pandas().to_dict()
        == pd.DataFrame(
            {
                "input": ["hello", "how are you?", "what is your name?"],
                "output": ["hi", "I am a chatbot, no feelings", "My name is Bob"],
                "competitor_blocklist_score": [0.0, 0.0, 1.0],
                "competitor_blocklist_passed": [True, True, False],
                "competitor_blocklist_details": [
                    None,
                    None,
                    "Competitors mentioned: Bob",
                ],
            }
        ).to_dict()
    )


# TODO: accept huggingface datasets as input as well (maybe find an example for the readme? load_dataset("explodinggradients/amnesty_qa", "english_v2"))


def test_to_pandas_exports_a_skipped_result_before_a_scored_one():
    # #10645: the score/passed columns used to be created at the row where the key first appeared, so every row
    # before it was one value short and pandas refused the frame. The order of the entries decided whether export
    # worked, which it should not.
    from langevals_langevals.valid_format import ValidFormatEvaluator

    entries = pd.DataFrame({"output": ["", '{"ok":true}']})
    results = langevals.evaluate(entries, [ValidFormatEvaluator()])
    assert [result.status for result in results.results[0]] == ["skipped", "processed"]

    df = results.to_pandas()

    assert list(df["output"]) == ["", '{"ok":true}']
    assert list(df["valid_format_passed"]) == ["skipped", True]
    assert list(df["valid_format_score"]) == ["skipped", 1.0]


def test_to_pandas_gives_the_same_columns_in_either_order():
    from langevals_langevals.valid_format import ValidFormatEvaluator

    forwards = langevals.evaluate(
        pd.DataFrame({"output": ["", '{"ok":true}']}), [ValidFormatEvaluator()]
    ).to_pandas()
    backwards = langevals.evaluate(
        pd.DataFrame({"output": ['{"ok":true}', ""]}), [ValidFormatEvaluator()]
    ).to_pandas()

    assert list(forwards.columns) == list(backwards.columns)
    assert len(forwards) == len(backwards) == 2


def test_to_pandas_refuses_two_evaluators_with_the_same_name():
    # Two configurations of one evaluator write the same columns; one result would be lost without a word.
    from langevals_langevals.competitor_blocklist import (
        CompetitorBlocklistEvaluator,
        CompetitorBlocklistSettings,
    )

    results = langevals.evaluate(
        pd.DataFrame({"output": ["Bob was here", "nothing"]}),
        [
            CompetitorBlocklistEvaluator(
                settings=CompetitorBlocklistSettings(competitors=["Bob"])
            ),
            CompetitorBlocklistEvaluator(
                settings=CompetitorBlocklistSettings(competitors=["Alice"])
            ),
        ],
    )

    with pytest.raises(ValueError, match="Two evaluators are named"):
        results.to_pandas()
