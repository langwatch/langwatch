from langevals_langevals.competitor_blocklist import (
    CompetitorBlocklistEvaluator,
    CompetitorBlocklistResult,
    CompetitorBlocklistSettings,
)
from langevals_langevals.valid_format import ValidFormatEvaluator
import langevals
import pandas as pd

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


def test_to_pandas_with_skipped_result_before_scored_result():
    entries = pd.DataFrame({"output": ["", '{"ok":true}']})

    results = langevals.evaluate(entries, [ValidFormatEvaluator()])

    assert [result.status for result in results.results[0]] == [
        "skipped",
        "processed",
    ]
    assert (
        results.to_pandas().to_dict()
        == pd.DataFrame(
            {
                "output": ["", '{"ok":true}'],
                "valid_format_details": ["Output is empty", None],
                "valid_format_passed": ["skipped", True],
                "valid_format_score": ["skipped", 1.0],
            }
        ).to_dict()
    )


def test_to_pandas_does_not_depend_on_result_order():
    entries = pd.DataFrame({"output": ['{"ok":true}', ""]})

    results = langevals.evaluate(entries, [ValidFormatEvaluator()])

    assert (
        results.to_pandas().to_dict()
        == pd.DataFrame(
            {
                "output": ['{"ok":true}', ""],
                "valid_format_passed": [True, "skipped"],
                "valid_format_score": [1.0, "skipped"],
                "valid_format_details": [None, "Output is empty"],
            }
        ).to_dict()
    )


# TODO: accept huggingface datasets as input as well (maybe find an example for the readme? load_dataset("explodinggradients/amnesty_qa", "english_v2"))
