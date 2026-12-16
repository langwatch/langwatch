"""Presidio on content that is not JSON but holds escaped line breaks.

A cut piece of an escaped chat log is not JSON, so its \\n stays a backslash and
an "n" and spaCy read "\\nMathilde" as one token: the surname was masked and the
first name left. Synthetic names only.
"""

import pytest
from langevals_presidio.pii_detection import (
    PresidioEntities,
    PresidioPIIDetectionEntry,
    PresidioPIIDetectionEvaluator,
    PresidioPIIDetectionSettings,
)

# The level the worker falls back to Presidio with: names and places on.
STRICT = PresidioPIIDetectionSettings(
    entities=PresidioEntities(person=True, location=True), min_threshold=0.5
)

FIRST_NAMES = [
    "Mathilde",
    "Paul",
    "Valérie",
    "Pieter",
    "Sanne",
    "Élodie",
    "Sophie",
    "Thomas",
    "Femke",
    "Lucas",
    "Camille",
    "Bram",
    "Chloé",
    "Hugo",
    "Lotte",
    "Julien",
    "Noor",
    "Maxime",
    "Anouk",
    "Antoine",
    "Ruben",
    "Léa",
    "Margot",
    "Joris",
    "Amélie",
    "Olivier",
    "Fleur",
    "Bastien",
    "Isabelle",
    "Wouter",
    "Manon",
    "Juliette",
]
SURNAMES = [
    "Dupont",
    "Martin",
    "Lambert",
    "Jansen",
    "Moreau",
    "Girard",
    "Bernard",
    "Leroy",
    "Bakker",
    "Petit",
    "Roux",
    "Visser",
    "Fontaine",
    "Smit",
    "Mercier",
    "Meijer",
    "Blanc",
    "Mulder",
    "Garnier",
    "Bos",
    "Chevalier",
    "Vos",
    "Faure",
    "Dekker",
    "Rousseau",
    "Brouwer",
    "Lefebvre",
    "Hendriks",
    "Boyer",
    "Willems",
    "Gauthier",
    "Kok",
]
MERCHANTS = [
    "NETFLIX",
    "LUNCH",
    "TEGELS",
    "CARREFOUR",
    "SPOTIFY",
    "AMAZON",
    "IKEA",
    "SHELL",
]


@pytest.fixture(scope="module")
def evaluator() -> PresidioPIIDetectionEvaluator:
    return PresidioPIIDetectionEvaluator(settings=STRICT)


def anonymized(evaluator: PresidioPIIDetectionEvaluator, text: str) -> str:
    result = evaluator.evaluate(PresidioPIIDetectionEntry(input=text))
    assert result.status == "processed", result
    return result.raw_response["anonymized"]


def transaction_lines() -> list[str]:
    return [
        f"{first} {last}: {MERCHANTS[i % len(MERCHANTS)]} -{10 + i},50 EUR"
        for i, (first, last) in enumerate(zip(FIRST_NAMES, SURNAMES, strict=True))
    ]


def test_a_first_name_after_an_escaped_line_break_is_masked(evaluator):
    piece = r"Transactions:\nMathilde Dupont: NETFLIX\nPaul Martin: LUNCH\nValérie Lambert: TEGELS"

    assert anonymized(evaluator, piece) == (
        r"Transactions:\n<PERSON>: NETFLIX\n<PERSON>: LUNCH\n<PERSON>: TEGELS"
    )


@pytest.mark.parametrize("escape", [r"\n", r"\r\n", r"\\n", r"\u000a"])
def test_no_first_name_is_left_beside_its_masked_surname(evaluator, escape):
    piece = "Transactions:" + escape + escape.join(transaction_lines())

    masked = anonymized(evaluator, piece)

    left = [first for first in FIRST_NAMES if f"{escape}{first} <" in masked]
    assert left == [], masked


@pytest.mark.parametrize("escape, character", [(r"\n", "\n"), (r"\t", "\t")])
def test_escaped_content_is_masked_as_its_real_characters_are(
    evaluator, escape, character
):
    """The same list with real line breaks or tabs is the reference: the escaped piece masks the same.

    Not \\r\\n: the copy must keep every offset, so it reads "  \\r\\n" where the real
    text has "\\r\\n", and spaCy's names move with the spaces (more are masked there).
    """
    lines = transaction_lines()

    escaped = anonymized(evaluator, "Transactions:" + escape + escape.join(lines))
    real = anonymized(evaluator, "Transactions:" + character + character.join(lines))

    assert escaped.split(escape) == real.split(character)


def test_findings_index_the_content_as_sent(evaluator):
    piece = r"Transactions:\nMathilde Dupont: NETFLIX\nPaul Martin: LUNCH\nValérie Lambert: TEGELS"

    result = evaluator.evaluate(PresidioPIIDetectionEntry(input=piece))

    found = [piece[f["start"] : f["end"]] for f in result.raw_response["results"]]
    assert sorted(found) == ["Mathilde Dupont", "Paul Martin", "Valérie Lambert"]


@pytest.mark.parametrize(
    "piece",
    [
        r"{\"role\": \"user\", \"content\": \"save it to C:\\new\"}",
        r"C:\\nadia\\notes and C:\\temp",
    ],
)
def test_escaped_quotes_and_backslashes_are_kept(evaluator, piece):
    assert anonymized(evaluator, piece) == piece


def test_json_content_is_still_unfolded_and_folded_back(evaluator):
    content = '{"msg": "Transactions:\\nMathilde Dupont: NETFLIX"}'

    assert (
        anonymized(evaluator, content) == '{"msg": "Transactions:\\n<PERSON>: NETFLIX"}'
    )


def test_a_name_in_a_tool_call_argument_is_masked(evaluator):
    """A tool call's arguments inside an escaped chat log escape their line breaks twice."""
    piece = (
        r'"arguments": "{\"report\": \"Transactions:\\nMathilde Dupont: NETFLIX'
        r'\\nPaul Martin: LUNCH\\nValérie Lambert: TEGELS\"}"}'
    )

    masked = anonymized(evaluator, piece)

    assert masked.startswith(
        r'"arguments": "{\"report\": \"Transactions:\\n<PERSON>: NETFLIX\\n<PERSON>: LUNCH\\n<PERSON>'
    ), masked
    assert not any(
        name in masked
        for name in ("Mathilde", "Dupont", "Paul", "Martin", "Valérie", "Lambert")
    )
