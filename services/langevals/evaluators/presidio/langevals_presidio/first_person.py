"""First-person pronouns are never a person.

spaCy's name recogniser now and then reads a capital "I" (or "I'm", "I've") as
a PERSON, which leaves an assistant's reply as "[PERSON]'m sorry". A span that
is only a first-person pronoun or its contraction is dropped before redaction.
"""

import re
from typing import Any

PERSON_ENTITY = "PERSON"

FIRST_PERSON = re.compile(r"i(?:['\u2019](?:m|ve|ll|d))?", re.IGNORECASE)


def is_first_person(span: str) -> bool:
    return FIRST_PERSON.fullmatch(span.strip()) is not None


def without_first_person_names(*, content: str, results: list[Any]) -> list[Any]:
    """`results` less each PERSON span of `content` that is only a pronoun."""
    return [
        result
        for result in results
        if result.entity_type != PERSON_ENTITY
        or not is_first_person(content[result.start : result.end])
    ]
