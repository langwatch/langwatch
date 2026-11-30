"""How detection reads content that is not JSON but holds escaped line breaks.

A cut piece of an escaped chat log is not JSON, so `evaluate` does not unfold
it. Its \\n, \\t and \\r then stay a backslash and a letter, and spaCy reads
"\\nMathilde" as one token: the surname is masked and the first name left.
Detection reads a copy instead where each escape is a space and the character
it stands for, the spaces of a run first, so the line break stands right
before the next word as in unfolded text. The copy keeps every offset, so the
findings index the content as sent and the anonymized text keeps its escapes.
An escaped backslash stays, so the "n" of "\\\\n" stays a letter; every other
escape, \\" included, stays as unfolded JSON keeps it.
"""

from typing import Any

_READ = {"n": "\n", "t": "\t", "r": "\r"}


def read_escapes(text: str) -> tuple[str, list[int]]:
    """The copy detection reads, and the offset of each backslash it read.

    A run of escapes, such as \\r\\n or \\n\\n, reads as its spaces first and then
    its characters, so what stands right before the next word is what unfolded
    text has there.
    """
    if "\\" not in text:
        return text, []
    out: list[str] = []
    escapes: list[int] = []
    run: list[str] = []
    i = 0
    while i < len(text):
        pair = text[i : i + 2]
        if len(pair) == 2 and pair[0] == "\\" and pair[1] in _READ:
            escapes.append(i)
            run.append(_READ[pair[1]])
            i += 2
            continue
        out.append(" " * len(run) + "".join(run))
        run = []
        step = 2 if pair == "\\\\" else 1
        out.append(text[i : i + step])
        i += step
    out.append(" " * len(run) + "".join(run))
    return "".join(out), escapes


def cover_escapes(results: list[Any], escapes: list[int]) -> list[Any]:
    """Widens a result with an edge inside a run of escapes over the run, so no mask splits one."""
    if not escapes:
        return results
    runs: list[tuple[int, int]] = []
    for at in escapes:
        if runs and runs[-1][1] == at:
            runs[-1] = (runs[-1][0], at + 2)
        else:
            runs.append((at, at + 2))
    for result in results:
        for start, end in runs:
            if start < result.start < end:
                result.start = start
            if start < result.end < end:
                result.end = end
    return results
