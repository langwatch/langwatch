"""Verdicts of the evaluators that call no model, through the evaluate route.

Exact Match used to compare JSON objects as text, so its punctuation strip read
499.5 and 49.95 as the same number, and an indented object never matched the
compact one a trace stores. Valid Format passed whitespace-only output and
Python or SQL that held only comments.
"""

import os
import sys

import httpx
import pytest

# Same import guard and evaluator selection as the other server tests (see
# test_evaluation_deadline): only the first file pytest collects imports it.
_original_argv = sys.argv
_original_preload = os.environ.get("DISABLE_EVALUATORS_PRELOAD")
sys.argv = ["server.py", "--only", "langevals,ragas"]
os.environ["DISABLE_EVALUATORS_PRELOAD"] = "1"
try:
    from langevals import server
finally:
    sys.argv = _original_argv
    if _original_preload is None:
        os.environ.pop("DISABLE_EVALUATORS_PRELOAD", None)
    else:
        os.environ["DISABLE_EVALUATORS_PRELOAD"] = _original_preload

server.original_env = os.environ.copy()


@pytest.fixture
def anyio_backend():
    return "asyncio"


async def evaluate(evaluator: str, entry: dict, settings: dict) -> dict:
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            f"/langevals/{evaluator}/evaluate",
            json={"data": [entry], "settings": settings},
        )
    assert response.status_code == 200, response.text
    [result] = response.json()
    return result


# @scenario "Exact Match compares JSON objects and arrays by value"
@pytest.mark.anyio
@pytest.mark.parametrize(
    "output, expected_output, passed",
    [
        ('{"refund_total": 499.5}', '{"refund_total": 49.95}', False),
        ('{\n  "a": 1,\n  "b": [1, 2]\n}', '{"a":1,"b":[1,2]}', True),
        ('{"b": 2, "a": 1}', '{"a": 1, "b": 2}', True),
        ('{"amount": 10}', '{"amount": 10.0}', True),
        ('{"ok": true}', '{"ok": 1}', False),
        ("[1, 2]", "[2, 1]", False),
        ('{"a": 1}', "[1]", False),
        ('{"status": "Approved"}', '{"status": "approved"}', True),
        ('{"name": " Ada! "}', '{"name": "ada"}', True),
    ],
)
async def test_exact_match_compares_json_by_value(output, expected_output, passed):
    result = await evaluate(
        "exact_match", {"output": output, "expected_output": expected_output}, {}
    )

    assert result["status"] == "processed"
    assert result["passed"] is passed
    assert result["score"] == (1 if passed else 0)


# @scenario "Exact Match compares JSON numbers exactly and survives deep nesting"
@pytest.mark.anyio
async def test_exact_match_keeps_large_integers_and_deep_nesting():
    big = await evaluate(
        "exact_match",
        {"output": '{"n": 9007199254740992}', "expected_output": '{"n": 9007199254740993}'},
        {},
    )
    nested = "[" * 600 + "1" + "]" * 600
    deep = await evaluate(
        "exact_match", {"output": nested, "expected_output": nested}, {}
    )

    too_deep = "[" * 100_000 + "]" * 100_000
    past_parser = await evaluate(
        "exact_match", {"output": too_deep, "expected_output": too_deep}, {}
    )

    assert big["passed"] is False
    assert deep["status"] == "processed"
    assert deep["passed"] is True
    assert past_parser["status"] == "processed"
    assert past_parser["passed"] is True


# @scenario "Exact Match still compares plain text with its text settings"
@pytest.mark.anyio
async def test_exact_match_plain_text_keeps_its_transforms():
    result = await evaluate(
        "exact_match", {"output": "  Hello!  ", "expected_output": "hello"}, {}
    )

    assert result["passed"] is True


# @scenario "Valid Format fails output that is only whitespace"
@pytest.mark.anyio
@pytest.mark.parametrize("format", ["json", "markdown", "python", "sql"])
async def test_valid_format_fails_whitespace_only_output(format):
    result = await evaluate("valid_format", {"output": "   \n  "}, {"format": format})

    assert result["status"] == "processed"
    assert result["passed"] is False
    assert result["score"] == 0


# @scenario "Valid Format fails Python or SQL that holds only comments"
@pytest.mark.anyio
@pytest.mark.parametrize(
    "format, output",
    [
        ("python", "# just a comment"),
        ("python", "# one\n# two\n"),
        ("sql", "-- a comment"),
        ("sql", "/* only a note */"),
    ],
)
async def test_valid_format_fails_comment_only_code(format, output):
    result = await evaluate("valid_format", {"output": output}, {"format": format})

    assert result["status"] == "processed"
    assert result["passed"] is False
    assert result["score"] == 0


# @scenario "Valid Format still passes real Python and SQL"
@pytest.mark.anyio
@pytest.mark.parametrize(
    "format, output",
    [("python", "# total\nprint(1 + 1)"), ("sql", "-- all\nSELECT 1")],
)
async def test_valid_format_passes_code_with_comments(format, output):
    result = await evaluate("valid_format", {"output": output}, {"format": format})

    assert result["passed"] is True


# @scenario "Exact Match follows its case setting inside JSON values"
@pytest.mark.anyio
async def test_exact_match_case_setting_applies_inside_json():
    strict = await evaluate(
        "exact_match",
        {"output": '{"status": "Approved"}', "expected_output": '{"status": "approved"}'},
        {"case_sensitive": True},
    )

    assert strict["passed"] is False


# @scenario "Exact Match leaves text that is not JSON on both sides to its text comparison"
@pytest.mark.anyio
@pytest.mark.parametrize(
    "output, expected_output",
    [
        ('{"a": "x"}', "{'a': 'x'}"),
        ('{"score": NaN}', '{"score": NaN}'),
    ],
)
async def test_exact_match_text_path_when_not_json_on_both_sides(output, expected_output):
    result = await evaluate(
        "exact_match", {"output": output, "expected_output": expected_output}, {}
    )

    assert result["status"] == "processed"
    assert result["passed"] is True


# @scenario "Valid Format skips an empty output"
@pytest.mark.anyio
async def test_valid_format_skips_empty_output():
    result = await evaluate("valid_format", {"output": ""}, {"format": "json"})

    assert result["status"] == "skipped"
