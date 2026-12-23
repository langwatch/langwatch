"""A pronoun is never a person, and a street address is a location."""

from types import SimpleNamespace

import pytest
from langevals_presidio.first_person import is_first_person, without_first_person_names
from langevals_presidio.street_address import street_address_recognizer


@pytest.mark.parametrize("span", ["I", "i", "I'm", "I\u2019m", "I've", "I'll", "I'd", " I "])
def test_first_person_pronouns_are_recognised(span):
    assert is_first_person(span)


@pytest.mark.parametrize("span", ["Ida", "Ian", "Iris", "Ivy Lee", "Ian's", "I am"])
def test_names_that_start_with_i_are_not_pronouns(span):
    assert not is_first_person(span)


def finding(entity_type: str, start: int, end: int) -> SimpleNamespace:
    return SimpleNamespace(entity_type=entity_type, start=start, end=end)


def test_a_pronoun_read_as_a_person_is_dropped_and_a_real_name_stays():
    content = "I'm sorry, Maria Silva. I've checked."
    pronoun_a = finding("PERSON", 0, 3)
    name = finding("PERSON", 11, 22)
    pronoun_b = finding("PERSON", 24, 28)
    other = finding("EMAIL_ADDRESS", 0, 3)

    kept = without_first_person_names(
        content=content, results=[pronoun_a, name, pronoun_b, other]
    )

    assert kept == [name, other]


def test_a_street_address_is_found_as_a_location():
    text = "Please post it to 1847 Juniper Hollow Road, Springfield."

    found = street_address_recognizer().analyze(text, ["LOCATION"])

    assert [text[r.start : r.end] for r in found] == ["1847 Juniper Hollow Road"]
    assert found[0].entity_type == "LOCATION"


@pytest.mark.parametrize(
    "text",
    ["It failed 3 times on the road.", "I have 12 apples near the Road", "Call 555 1234"],
)
def test_ordinary_text_is_not_an_address(text):
    assert street_address_recognizer().analyze(text, ["LOCATION"]) == []


@pytest.mark.parametrize(
    "text",
    [
        "Python 3 Google Drive integration failed.",
        "In 2025 Google Drive added it.",
        "Run 2 Test Drive now.",
        "in 1999 Test Way started",
    ],
)
# @scenario "Ordinary text with a number and a street word is not an address"
def test_product_text_with_a_number_and_a_street_word_is_not_an_address(text):
    assert street_address_recognizer().analyze(text, ["LOCATION"]) == []


@pytest.mark.parametrize(
    "text, expected",
    [
        ("Post it to 1847 Juniper Hollow Road, Springfield.", "1847 Juniper Hollow Road"),
        ("We are at 350 5th Avenue", "350 5th Avenue"),
        ("Lives at 221B Baker Street.", "221B Baker Street"),
        ("Send it to 12 Elm Drive, Leeds", "12 Elm Drive"),
    ],
)
def test_real_street_addresses_are_found(text, expected):
    found = street_address_recognizer().analyze(text, ["LOCATION"])

    assert [text[r.start : r.end] for r in found] == [expected]
