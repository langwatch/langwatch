"""How detection reads content that is not JSON but holds escaped line breaks.

A cut piece of an escaped chat log is not JSON, so `evaluate` does not unfold
it, and spaCy reads "\\nMathilde" as one token: the surname is masked and the
first name left. Detection reads a copy instead where \\n, \\t, \\r, their
\\u000a, \\u000d, \\u0009 forms and their double-escaped forms \\\\n, \\\\t, \\\\r
(a tool call's arguments inside a chat log) read as the character they stand
for. Each escape keeps its length: a run reads as spaces and then its
characters, so the line break stands right before the next word as in
unfolded text, and the findings index the content as sent.

Trade-off: a backslash and an "n", "t" or "r" in plain text, such as the
Windows path C:\\new or C:\\\\new, reads as a line break or a tab too. An
escaped backslash before anything else passes whole; every other escape,
\\" and \\\\\\" included, stays as written. The PII redaction model reads
content the same way; tests/test_escaped_line_breaks.py holds the shared cases.
"""

from typing import Any

_READ = {"n": "\n", "t": "\t", "r": "\r"}
_UNICODE_READ = {"000a": "\n", "000d": "\r", "0009": "\t"}


def _escape_at(text: str, i: int) -> tuple[str, int]:
    """The character the escape at `text[i]`, a backslash, stands for and its length, or ("", 0)."""
    if text[i + 1 : i + 2] in _READ:
        return _READ[text[i + 1]], 2
    if text[i + 1 : i + 2] == "u" and text[i + 2 : i + 6].lower() in _UNICODE_READ:
        return _UNICODE_READ[text[i + 2 : i + 6].lower()], 6
    if text[i + 1 : i + 2] == "\\" and text[i + 2 : i + 3] in _READ:
        return _READ[text[i + 2]], 3
    return "", 0


def read_escapes(text: str) -> tuple[str, list[tuple[int, int]]]:
    """The copy detection reads, and the [start, end) range of each run of escapes it read."""
    if "\\" not in text:
        return text, []
    out: list[str] = []
    runs: list[tuple[int, int]] = []
    chars: list[str] = []
    run_start = run_length = 0

    def flush() -> None:
        nonlocal run_length
        if run_length:
            out.append(" " * (run_length - len(chars)) + "".join(chars))
            runs.append((run_start, run_start + run_length))
            chars.clear()
            run_length = 0

    i = 0
    while i < len(text):
        char, length = _escape_at(text, i) if text[i] == "\\" else ("", 0)
        if length:
            if not run_length:
                run_start = i
            chars.append(char)
            run_length += length
            i += length
            continue
        flush()
        step = 2 if text[i : i + 2] == "\\\\" else 1
        out.append(text[i : i + step])
        i += step
    flush()
    return "".join(out), runs


def cover_escapes(results: list[Any], runs: list[tuple[int, int]]) -> list[Any]:
    """Widens a result with an edge inside a run of escapes over the whole run, so no mask splits one."""
    for result in results:
        for start, end in runs:
            if start < result.start < end:
                result.start = start
            if start < result.end < end:
                result.end = end
    return results
