"""A pronoun is never a person."""

from types import SimpleNamespace

import pytest
from langevals_presidio.first_person import is_first_person, without_first_person_names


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
