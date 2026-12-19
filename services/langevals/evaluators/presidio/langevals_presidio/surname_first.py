"""A surname written before a comma and a found name, whole: DE LA CRUZ, Ana.

The same rule the PII model's answers get in modules/data-privacy
(pii-surname-first.rules.ts). Spec:
specs/evaluators/langevals-presidio-allcaps-person-names.feature
"""

import re
from bisect import bisect_right
from typing import Any

from presidio_analyzer import RecognizerResult

PERSON_ENTITY = "PERSON"

# Words of a surname before the one next to its comma.
MAX_LEADING_WORDS = 3

# The comma and gap between a surname and the name after it.
GAP_BEFORE_NAME = re.compile(r",[ \t]*\n?\Z")
COMMA_REACH = 80

# Words that join a surname in any case: DE LA CRUZ, van der Berg.
PARTICLES = frozenset(
    "DE LA LAS LOS DEL DELLA DA DAS DO DOS DU DI LE LES VAN VON DER DEN TER TEN"
    " BIN IBN AL EL ST".split()
)

# Capital words that open a phrase, never a surname: FROM DE LA CRUZ.
CAPITAL_STOP_WORDS = frozenset(
    "A AN AND OR OF THE TO FROM BY FOR IN ON AT AS WITH VIA PER RE FW FWD CC"
    " IT IS ARE WAS BE NO NOT".split()
)

JOINS = "'’-"


def _letter_count(word: str) -> int:
    return sum(1 for character in word if character.isalpha())


def _word_start(text: str, end: int) -> int:
    start = end
    while start > 0:
        character = text[start - 1]
        if character.isalpha():
            start -= 1
        elif character in JOINS and start < end and start >= 2 and text[start - 2].isalpha():
            start -= 1
        else:
            break
    return start


def _words_before(text: str, end: int) -> list[tuple[str, int]]:
    """The words, letters joined by apostrophes or hyphens, before `end` on one line."""
    words: list[tuple[str, int]] = []
    to = end
    while len(words) <= MAX_LEADING_WORDS:
        start = _word_start(text, to)
        if start == to or (start > 0 and (text[start - 1].isalnum() or text[start - 1] == "_")):
            break
        words.insert(0, (text[start:to], start))
        gap = start
        while gap > 0 and text[gap - 1] in " \t":
            gap -= 1
        if gap == start:
            break
        to = gap
    return words


def _is_leading_surname_word(word: str) -> bool:
    upper = word.upper()
    if upper in PARTICLES:
        return True
    is_capitals = word == upper and word != word.lower()
    return is_capitals and _letter_count(word) >= 2 and word not in CAPITAL_STOP_WORDS


def surname_start(text: str, comma_at: int) -> int | None:
    """Where the surname ending at `comma_at` starts, when it is more than one word or holds a join.

    The word next to the comma starts with a capital; a word before it is a
    particle or in capitals.
    """
    words = _words_before(text, comma_at)
    if not words:
        return None
    last = words[-1][0]
    if not last[:1].isupper() or _letter_count(last) < 2:
        return None
    first = len(words) - 1
    while first > 0 and len(words) - first <= MAX_LEADING_WORDS:
        if not _is_leading_surname_word(words[first - 1][0]):
            break
        first -= 1
    surname = words[first:]
    whole = len(surname) > 1 or any(
        join in word for word, _ in surname for join in JOINS
    )
    return surname[0][1] if whole else None


class _PersonSpans:
    """The PERSON spans of `results`, sorted, to ask in log time whether one covers a range."""

    def __init__(self, results: list[Any]):
        spans = sorted(
            (result.start, result.end)
            for result in results
            if result.entity_type == PERSON_ENTITY
        )
        self.starts = [start for start, _ in spans]
        self.reach: list[int] = []
        for _, end in spans:
            self.reach.append(max(end, self.reach[-1]) if self.reach else end)

    def covers(self, start: int, end: int) -> bool:
        at = bisect_right(self.starts, start)
        return at > 0 and self.reach[at - 1] >= end


def _inside_a_surname(
    result: Any, *, starts: list[int], surnames: list[RecognizerResult]
) -> bool:
    """Whether `result` sits inside one of `surnames`, sorted by `starts` and never overlapping."""
    at = bisect_right(starts, result.start)
    return at > 0 and surnames[at - 1].end >= result.end


def with_whole_surnames(
    *, content: str, results: list[Any], case_sensitive: tuple[str, ...]
) -> list[Any]:
    """`results` with each surname written before a comma and a found name as one person.

    A case-sensitive span inside that surname (DE and LA read as places) gives
    way to it, so the score counts the name once.
    """
    found = _PersonSpans(results)
    surnames: dict[tuple[int, int], RecognizerResult] = {}
    for result in results:
        if result.entity_type != PERSON_ENTITY:
            continue
        before = content[max(0, result.start - COMMA_REACH) : result.start]
        gap = GAP_BEFORE_NAME.search(before)
        if not gap:
            continue
        comma_at = result.start - len(gap.group(0))
        start = surname_start(content, comma_at)
        if start is None or (start, comma_at) in surnames:
            continue
        if found.covers(start, comma_at):
            continue
        surnames[(start, comma_at)] = RecognizerResult(
            entity_type=PERSON_ENTITY,
            start=start,
            end=comma_at,
            score=result.score,
        )
    if not surnames:
        return results
    by_start = sorted(surnames.values(), key=lambda surname: surname.start)
    starts = [surname.start for surname in by_start]
    kept = [
        result
        for result in results
        if result.entity_type not in case_sensitive
        or not _inside_a_surname(result, starts=starts, surnames=by_start)
    ]
    return kept + list(surnames.values())
