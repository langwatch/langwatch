"""A surname written before a comma and a found name, as one person: DE LA CRUZ, Ana.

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

# Letters before a non-particle capital word of a surname: GARCIA LOPEZ, not SAP CRM.
MIN_LEADING_WORD_LETTERS = 4

# The comma and gap between a surname and the name after it.
GAP_BEFORE_NAME = re.compile(r",[ \t]*\n?\Z")
COMMA_REACH = 80

# Words that join a surname in capitals, written in capitals or lower case: van der BERG.
PARTICLES = frozenset(
    "DE LA LAS LOS DEL DELLA DA DAS DO DOS DU DI LE LES VAN VON DER DEN TER TEN"
    " BIN IBN AL EL ST".split()
)

# Capital words that are no surname: phrase words, headings, teams, company suffixes, days.
COMMON_CAPITAL_WORDS = frozenset(
    """A AN AND OR OF THE TO FROM BY FOR IN ON AT AS WITH VIA PER RE FW FWD CC IT IS ARE WAS BE NO
    NOT ALL ANY ABOUT AFTER BEFORE THEN WHEN WHERE WHAT WHICH WHO THIS THAT THESE THOSE INTO ONTO
    OVER UNDER PLEASE NOTE NOTICE URGENT IMPORTANT ATTENTION ATTN WARNING ERROR DEAR HELLO HI THANKS
    THANK REGARDS SUPPORT TEAM SALES SERVICE SERVICES CUSTOMER CLIENT ACCOUNT ACCOUNTS BILLING ADMIN
    OFFICE DEPARTMENT DEPT GROUP HELP DESK CORP INC LTD LLC GMBH COMPANY END START DONE OPEN CLOSED
    PENDING NEW OLD FINAL UPDATE REPORT TICKET ORDER INVOICE PAYMENT REFUND STATUS CALL MAIL EMAIL
    PHONE CHAT SYSTEM DATA PRODUCT PROJECT MANAGER OWNER LEAD HEAD CHIEF INFO TODAY TOMORROW MONDAY
    TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY
    AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER""".split()
)

JOINS = "'’-"
JOIN_SPLIT = re.compile(r"['’-]")
VOWEL_OR_NON_ASCII = re.compile(r"[AEIOUY]|[^\x00-\x7F]")


def _letter_count(word: str) -> int:
    return sum(1 for character in word if character.isalpha())


def _is_capitals(word: str) -> bool:
    return word == word.upper() and word != word.lower()


def _reads_as_name(word: str) -> bool:
    """Not a common capital word, and a vowel or a letter outside ASCII, as no acronym like CRM has."""
    upper = word.upper()
    return upper not in COMMON_CAPITAL_WORDS and bool(VOWEL_OR_NON_ASCII.search(upper))


def _is_surname_word(word: str) -> bool:
    last_part = JOIN_SPLIT.split(word)[-1]
    return word[:1].isupper() and _letter_count(word) >= 2 and _reads_as_name(last_part)


def _is_leading_surname_word(word: str) -> bool:
    if word.upper() in PARTICLES:
        return _is_capitals(word) or word == word.lower()
    return (
        _is_capitals(word)
        and _letter_count(word) >= MIN_LEADING_WORD_LETTERS
        and _reads_as_name(word)
    )


def _word_start(text: str, end: int) -> int:
    start = end
    while start > 0:
        character = text[start - 1]
        is_join = (
            character in JOINS
            and start < end
            and start >= 2
            and text[start - 2].isalpha()
        )
        if not character.isalpha() and not is_join:
            break
        start -= 1
    return start


def _words_before(text: str, end: int) -> list[tuple[str, int]]:
    """The words, letters joined by apostrophes or hyphens, before `end` on one line."""
    words: list[tuple[str, int]] = []
    to = end
    while len(words) <= MAX_LEADING_WORDS:
        start = _word_start(text, to)
        if start == to or (
            start > 0 and (text[start - 1].isalnum() or text[start - 1] == "_")
        ):
            break
        words.insert(0, (text[start:to], start))
        gap = start
        while gap > 0 and text[gap - 1] in " \t":
            gap -= 1
        if gap == start:
            break
        to = gap
    return words


def surname_start(text: str, comma_at: int) -> int | None:
    """Where the surname ending at `comma_at` starts, when it is more than one word or holds a join.

    The word next to the comma starts with a capital and reads as a name.
    Words before it count only before a surname in capitals: particles, and
    capital words of four letters or more that read as a name.
    """
    words = _words_before(text, comma_at)
    if not words or not _is_surname_word(words[-1][0]):
        return None
    last = words[-1][0]
    first = len(words) - 1
    while (
        _is_capitals(last)
        and first > 0
        and len(words) - first <= MAX_LEADING_WORDS
        and _is_leading_surname_word(words[first - 1][0])
    ):
        first -= 1
    surname = words[first:]
    whole = len(surname) > 1 or any(join in last for join in JOINS)
    return surname[0][1] if whole else None


class _Covering:
    """Spans sorted by start, to ask in log time whether one covers a range."""

    def __init__(self, spans: list[tuple[int, int]]):
        spans = sorted(spans)
        self.starts = [start for start, _ in spans]
        self.reach: list[int] = []
        for _, end in spans:
            self.reach.append(max(end, self.reach[-1]) if self.reach else end)

    def covers(self, start: int, end: int) -> bool:
        at = bisect_right(self.starts, start)
        return at > 0 and self.reach[at - 1] >= end


def with_whole_surnames(
    *, content: str, results: list[Any], case_sensitive: tuple[str, ...]
) -> list[Any]:
    """`results` with each "SURNAME, Forename" as one person.

    The surname is the whole run `surname_start` reads, or a person result that
    ends at the comma (GONZALEZ, Maria). Case-sensitive results inside the
    person give way to it (DE and LA read as places), so it counts once.
    """
    persons = [result for result in results if result.entity_type == PERSON_ENTITY]
    found = _Covering([(result.start, result.end) for result in persons])
    ending_at: dict[int, int] = {}
    for result in persons:
        ending_at[result.end] = min(result.start, ending_at.get(result.end, result.end))

    joined: dict[tuple[int, int], RecognizerResult] = {}
    for result in persons:
        gap = GAP_BEFORE_NAME.search(content, max(0, result.start - COMMA_REACH), result.start)
        if not gap:
            continue
        comma_at = gap.start()
        starts = [
            start
            for start in (surname_start(content, comma_at), ending_at.get(comma_at))
            if start is not None and start < comma_at
        ]
        if not starts:
            continue
        span = (min(starts), result.end)
        if span in joined or found.covers(*span):
            continue
        joined[span] = RecognizerResult(
            entity_type=PERSON_ENTITY, start=span[0], end=span[1], score=result.score
        )
    if not joined:
        return results
    covering = _Covering(list(joined))
    kept = [
        result
        for result in results
        if result.entity_type not in case_sensitive
        or not covering.covers(result.start, result.end)
    ]
    return kept + list(joined.values())
