"""Widen a person found after a comma to the whole name: "VAN DER BERG, Jan".

The same rule as `pii-surname-first.rules.ts`, on the results of Presidio. Offsets are code
points. Where the TypeScript rule adds a finding, this one replaces the results inside it.
"""

import re
import unicodedata
from typing import Any, NamedTuple

from presidio_analyzer import RecognizerResult

from langevals_presidio.ordinary_words import ORDINARY_WORDS

_LOOK_BACK = 100
_MOST_WORDS = 7

_OPENING_PARTICLES = frozenset(
    (
        "van von vande dal vom zu zum zur der den de del della dello degli dei di da das do "
        "dos du des la las le les lo los el al ter ten te 't bin ibn bint abu ben bar af av st "
        "saint san santa mac mc ó ní ua"
    ).split()
)
_INNER_PARTICLES = _OPENING_PARTICLES | frozenset("dem y e i und in op a en het tot".split())
_NO_SURNAMES = ORDINARY_WORDS | frozenset(
    (
        "co founder vice deputy ex non anti pre semi multi sub x ray city town ville junior "
        "senior jr sr phd msc bsc ba ma md mba esq rn cpa buenos aires janeiro paulo salvador "
        "francisco diego"
    ).split()
)
# Particles that only surnames have, so even an ordinary word after one is a surname.
_ONLY_IN_SURNAMES = frozenset(
    "van von vande vander ter ten dal del della dello di da do dos du de le la mac mc ben".split()
)
_PLACE_WORDS = frozenset(
    "in at near of to from around en à a nach aus près cerca presso em naar uit bij te".split()
)
_BEFORE_SURNAME = frozenset(
    (
        "by to for with and also see via per or as is was saw met not from door aan voor met en "
        "ook zie of als durch für mit und auch siehe oder"
    ).split()
)

_WORD = re.compile(r"[^\s\ufeff]{1,60}")
_LINE_BREAK = re.compile(r"[\n\r\u2028\u2029]")
# What may stand between the comma and a first name: some spaces and one line break.
_COMMA = r",[ \t\u00a0]{0,40}(?:\r?\n[ \t\u00a0]{0,40})?"
_COMMA_REACH = 84
_COMMA_BEFORE = re.compile(_COMMA + r"\Z")
_COMMA_INSIDE = re.compile(_COMMA + r"(?=[^\W\d_])")
_BREAK_FIRST = re.compile(r"[ \t\u00a0]*[\r\n]")
_OPENING_SIGNS = re.compile(r"^.{0,40}[\"“”‘«»„(\[{<>|:;=*_#/\\,.]")
_SMALL_START = re.compile(r"^(?:[dlDL]['’]|[aA][lnrsd]-|[eE]l-|['’]t-?|[hnt](?=[^\W\d_]))")
_CAPITAL_PARTICLE = re.compile(r"^v[ao]n")
_ESCAPED_BREAKS = re.compile(r"(\\{1,2})r(\\{1,2})n|(\\{1,2})([nrt])|(\\{1,2})u000[aAdD]")

# Shapes: A capital, a small letter, o letter of a script without capitals, m mark.
_ALL_CAPITALS = re.compile(r"^(?:Am{0,2}){1,40}(?:['-](?:Am{0,2}){1,40}){0,4}\Z")
_AS_WRITTEN = re.compile(r"^A'?[Aaom]{0,30}(?:['-][Aaom]{1,30}){0,4}\Z")
_UNCASED = re.compile(r"^[om]{1,30}(?:['-][om]{1,30}){0,4}\Z")
_GENITIVE = re.compile(r"'[sS]\Z")
_OPENING_QUOTE = re.compile(r"^'A[Aaom']")
_ORGANISATION = re.compile(r"^A{2,}-Aa")
_JOINED = re.compile(r"[Aaom]['-][Aao]")
_TWO_WORDS = re.compile(r"[Aaom][ \t]+[Aao]")


# The widest space between two words of one surname; more stands between two columns.
_WIDEST_SPACE = 8


class _Word(NamedTuple):
    text: str
    small: str
    shape: str
    start: int
    end: int
    opens_value: bool


def _shape_of_letter(letter: str) -> str:
    if letter in "'’׳":
        return "'"
    category = unicodedata.category(letter)
    if category == "Lu":
        return "A"
    if category == "Lo":
        return "o"
    if category.startswith("L"):
        return "a"
    if category.startswith("M"):
        return "m"
    return letter if letter in "- \t" else "."


def _shape_of(text: str) -> str:
    return "".join(map(_shape_of_letter, text))


def _read_escaped_line_breaks(content: str) -> str:
    """Write an escaped line break as a real one after spaces, so no offset moves."""

    def real_break(match: re.Match[str]) -> str:
        if match[1]:
            sign = "\r\n"
        elif match[4]:
            sign = {"n": "\n", "r": "\r", "t": "\t"}[match[4]]
        else:
            sign = "\n"
        return sign.rjust(len(match[0]))

    return _ESCAPED_BREAKS.sub(real_break, content)


def _words_before(*, text: str, end: int) -> list[_Word]:
    """The words of the line that ends at `end`, without the signs before them."""
    begin = max(0, end - _LOOK_BACK)
    line = _LINE_BREAK.split(text[begin:end])[-1]
    line_start = end - len(line)
    words = []
    for match in _WORD.finditer(line):
        opening = _OPENING_SIGNS.match(match[0])
        signs = opening.end() if opening else 0
        # The straight quote of "'GARCIA" opens a value; that of "'t Hart" is a letter's.
        if _OPENING_QUOTE.match(_shape_of(match[0][signs:])):
            signs += 1
        if match.start() == 0 and line_start == begin > 0 and signs == 0:
            continue
        word = match[0][signs:]
        start = line_start + match.start() + signs
        small = unicodedata.normalize("NFC", word).lower()
        words.append(
            _Word(word, small, _shape_of(word), start, start + len(word), signs > 0)
        )
    return words


def _is_name_shaped(word: _Word) -> bool:
    if _ORGANISATION.match(word.shape) or re.search(r"['’][sS]\Z", word.text):
        return False
    if _AS_WRITTEN.match(word.shape) or _UNCASED.match(word.shape):
        return True
    small_start = _SMALL_START.match(word.text)
    return bool(small_start and _AS_WRITTEN.match(word.shape[small_start.end() :]))


def _is_surname_word(word: _Word) -> bool:
    if not _is_name_shaped(word) or word.small in _NO_SURNAMES:
        return False
    return "-" not in word.small or not _NO_SURNAMES.issuperset(word.small.split("-"))


def _has_own_particle(words: list[_Word]) -> bool:
    """ "Del Rio", "van der Ende": an ordinary word that a particle makes a surname."""
    at = len(words) - 2
    while (
        at > 0
        and words[at].small in ("der", "den", "de", "het")
        and words[at - 1].small in _ONLY_IN_SURNAMES
    ):
        at -= 1
    if at < 0 or words[-1].opens_value or not _is_name_shaped(words[-1]):
        return False
    is_written = words[at].shape[:1] == "A" or _CAPITAL_PARTICLE.match(words[at].text)
    return bool(is_written) and words[at].small in _ONLY_IN_SURNAMES


def _goes_before(*, word: _Word, chain: list[_Word], is_capitals: bool) -> bool:
    first = chain[0]
    if first.opens_value or len(chain) == _MOST_WORDS:
        return False
    if first.start - word.end > _WIDEST_SPACE:
        return False
    if _UNCASED.match(word.shape):
        return False
    if word.small in _INNER_PARTICLES:
        return True
    return bool(_ALL_CAPITALS.match(word.shape)) == is_capitals and _is_surname_word(word)


def _chain_of(words: list[_Word]) -> list[_Word]:
    """The last words that can be a surname together."""
    if not words or not (_is_surname_word(words[-1]) or _has_own_particle(words)):
        return []
    is_capitals = bool(_ALL_CAPITALS.match(words[-1].shape))
    chain = [words[-1]]
    for word in reversed(words[:-1]):
        if not _goes_before(word=word, chain=chain, is_capitals=is_capitals):
            break
        chain.insert(0, word)
    inner_only = _INNER_PARTICLES - _OPENING_PARTICLES
    while chain and chain[0].small in inner_only:
        chain.pop(0)
    return chain


def _may_start(*, chain: list[_Word], before: _Word | None) -> bool:
    """Whether a surname can start here, given the word before it on the same line."""
    first = chain[0]
    if first.opens_value or before is None or not re.search("[Aao]", before.shape):
        return True
    if before.small in _BEFORE_SURNAME:
        return True
    if before.small in _PLACE_WORDS:
        return False
    return first.small not in _OPENING_PARTICLES or bool(_ALL_CAPITALS.match(first.shape))


def _is_list_of_people(*, chain: list[_Word], after: str) -> bool:
    """ "Peter Holm, Flemming Vik" is a list of two people: both sides are whole names."""
    is_plain = len(chain) > 1 and chain[0].small not in _OPENING_PARTICLES
    is_capitals = _ALL_CAPITALS.match(chain[0].shape)
    return is_plain and not is_capitals and bool(_TWO_WORDS.search(_shape_of(after)))


def _may_go_over(*, chain: list[_Word], after: str) -> bool:
    """ "Acme Support,\\nJan" ends a line; only a particle or capitals make it a surname."""
    first = chain[0]
    return (
        not _BREAK_FIRST.match(after)
        or first.small in _OPENING_PARTICLES
        or bool(_ALL_CAPITALS.match(first.shape))
    )

def _surname_start(*, text: str, comma: int, end: int) -> int | None:
    words = _words_before(text=text, end=comma)
    if not words or words[-1].end != comma:
        return None
    chain = _chain_of(words)
    if not chain or (len(chain) == 1 and not _JOINED.search(chain[0].shape)):
        return None
    after = text[comma + 1 : end]
    if _is_list_of_people(chain=chain, after=after):
        return None
    if not _may_go_over(chain=chain, after=after):
        return None
    before = words[-len(chain) - 1] if len(words) > len(chain) else None
    return chain[0].start if _may_start(chain=chain, before=before) else None


def _comma_of(*, text: str, start: int, end: int) -> int | None:
    """The comma between surname and first name: right before the result, or inside it."""
    begin = max(0, start - _COMMA_REACH)
    before = _COMMA_BEFORE.search(text[begin:start])
    if before:
        return begin + before.start()
    inside = _COMMA_INSIDE.search(text[start : min(end, start + _LOOK_BACK)])
    return start + inside.start() if inside and inside.start() > 0 else None


def _whole_names(*, content: str, persons: list[Any]) -> list[tuple[int, int]]:
    view = _read_escaped_line_breaks(content)
    known = {(person.start, person.end) for person in persons}
    by_start = sorted(persons, key=lambda person: person.start)
    # One word in capitals is a surname before a comma only where a person was found there.
    alone = {
        person.end: person.start
        for person in persons
        if _ALL_CAPITALS.match(_shape_of(view[person.start : person.end]))
    }
    added = []
    following = reached = 0
    for person in by_start:
        comma = _comma_of(text=view, start=person.start, end=person.end)
        if comma is None:
            continue
        start = _surname_start(text=view, comma=comma, end=person.end)
        if start is None and not _ALL_CAPITALS.match(
            _shape_of(view[comma + 1 : person.end].strip())
        ):
            start = alone.get(comma)
        if start is None or start >= person.start:
            continue
        while following < len(by_start) and by_start[following].start <= start:
            reached = max(reached, by_start[following].end)
            following += 1
        # A surname found whole ends at the comma: it and the first name become one person.
        if reached <= comma and (start, person.end) not in known:
            known.add((start, person.end))
            added.append((start, person.end))
    return _widest_of(added)

def _widest_of(ranges: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """The ranges, in order, without those inside another one."""
    widest: list[tuple[int, int]] = []
    for start, end in sorted(ranges, key=lambda each: (each[0], -each[1])):
        if not widest or end > widest[-1][1]:
            widest.append((start, end))
    return widest


def with_whole_surnames(
    *, content: str, results: list[Any], case_sensitive: tuple[str, ...]
) -> list[Any]:
    """The results, with one result for each person whose surname was found in part.

    It takes the place of the persons inside it, and of the kinds in `case_sensitive`.
    """
    persons = [result for result in results if result.entity_type == "PERSON"]
    added = _whole_names(content=content, persons=persons) if persons else []
    if not added:
        return results
    replaced = {"PERSON", *case_sensitive}
    kept = [
        result
        for result in results
        if result.entity_type not in replaced or not _is_inside(result=result, ranges=added)
    ]
    whole = [
        RecognizerResult(entity_type="PERSON", start=start, end=end, score=1.0)
        for start, end in added
    ]
    return kept + whole


def _is_inside(*, result: Any, ranges: list[tuple[int, int]]) -> bool:
    """Whether one of the ranges, sorted by start, covers the result."""
    low, high = 0, len(ranges)
    while low < high:
        middle = (low + high) // 2
        if ranges[middle][0] <= result.start:
            low = middle + 1
        else:
            high = middle
    # Persons hardly ever overlap, so one of the last few that start before it is enough.
    return any(result.end <= end for _, end in ranges[max(0, low - 3) : low])
