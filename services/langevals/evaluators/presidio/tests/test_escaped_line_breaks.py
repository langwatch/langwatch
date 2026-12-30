"""The copy detection reads for content that is not JSON, and the widening of results over it.

The view cases are shared with the PII redaction model's Go tests: the same
inputs give the same views there.
"""

from types import SimpleNamespace

import pytest
from langevals_presidio.escaped_line_breaks import cover_escapes, read_escapes

VIEW_CASES = [
    ("newline", r"a\nB", "a \nB"),
    ("tab", r"a\tB", "a \tB"),
    ("return and newline", r"a\r\nB", "a  \r\nB"),
    ("blank line", r"a\n\nB", "a  \n\nB"),
    ("escape at the start", r"\nB", " \nB"),
    ("escape at the end", r"a\n", "a \n"),
    ("unicode escapes", r"x\u000aY\u000DZ\u0009W", "x     \nY     \rZ     \tW"),
    ("double-escaped newline", r"Hi\\nMathilde", "Hi  \nMathilde"),
    ("double-escaped run", r"a\\r\\nB", "a    \r\nB"),
    ("mixed run", r"a\n\u000aB", "a      \n\nB"),
    ("windows path", r"C:\\new", "C:  \new"),
    ("two escaped backslashes and n", r"\\\\n", "\\\\  \n"),
    ("escaped backslash then newline", r"x\\\nY", "x\\\\ \nY"),
    ("escaped quote", r"{\"msg\": \"Hi\"}", r"{\"msg\": \"Hi\"}"),
    ("double-escaped quote", r"\\\"Hi\\\"", r"\\\"Hi\\\""),
    (
        "tool call argument",
        r"{\"arguments\": \"{\\\"msg\\\": \\\"Hi\\nMathilde Dupont\\\"}\"}",
        r"{\"arguments\": \"{\\\"msg\\\": \\\"Hi" + "  \n" + r"Mathilde Dupont\\\"}\"}",
    ),
    ("other escapes", r"\u00e9\/\b\x", r"\u00e9\/\b\x"),
    ("lone backslash at the end", "Paul\\", "Paul\\"),
    ("no backslash", "Mathilde Dupont", "Mathilde Dupont"),
    ("wide characters before", r"Zoë 日本\nAnna", "Zoë 日本 \nAnna"),
]


@pytest.mark.parametrize(
    "text, view", [case[1:] for case in VIEW_CASES], ids=[c[0] for c in VIEW_CASES]
)
def test_read_escapes_reads_escapes_as_their_characters(text, view):
    read, _ = read_escapes(text)

    assert read == view
    assert len(read) == len(text)


def result(start: int, end: int) -> SimpleNamespace:
    return SimpleNamespace(start=start, end=end)


def test_cover_escapes_widens_results_over_whole_runs():
    # Z o ë at 0-2, the run \r\n at 3-6, Anna at 7-10, \u000a at 11-16, Paul at 17-20.
    _, runs = read_escapes(r"Zoë\r\nAnna\u000aPaul")
    spans = [
        (0, 3),
        (0, 4),
        (0, 6),
        (4, 11),
        (6, 11),
        (7, 11),
        (7, 12),
        (16, 21),
        (3, 7),
    ]

    covered = cover_escapes([result(s, e) for s, e in spans], runs)

    assert [(r.start, r.end) for r in covered] == [
        (0, 3),
        (0, 7),
        (0, 7),
        (3, 11),
        (3, 11),
        (7, 11),
        (7, 17),
        (11, 21),
        (3, 7),
    ]


def test_cover_escapes_at_the_edges_of_the_text():
    _, runs = read_escapes(r"\nAnna\n")

    covered = cover_escapes([result(1, 6), result(2, 7)], runs)

    assert [(r.start, r.end) for r in covered] == [(0, 6), (2, 8)]


def test_cover_escapes_leaves_text_without_escapes_alone():
    _, runs = read_escapes("Mathilde Dupont")

    assert [(r.start, r.end) for r in cover_escapes([result(0, 8)], runs)] == [(0, 8)]
