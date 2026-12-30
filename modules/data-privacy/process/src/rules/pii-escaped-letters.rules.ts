/**
 * A text with its escapes read: its letters, its signs too, or its runs of whitespace as one space,
 * so a name or a pattern is found however it was written, and its ranges placed back.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import type { TextRange } from "./pii-name-rule.rules.ts";

const ESCAPED_LETTER = /\\{1,8}u([\da-fA-F]{4})/g;

/** A letter's escape, or a quote or slash behind its backslashes, however often it was escaped. */
const ESCAPED_CHARACTER = /(?<!\\)\\+(?:u([\da-fA-F]{4})|(["/]))/g;

/** Whitespace that is not already one space, a no-break space's escape included; or a letter. */
const LETTER_OR_RUN = /(?:\s|\\{1,8}u00[aA]0){2,}|[^\S ]|\\{1,8}u00[aA]0|\\{1,8}u([\da-fA-F]{4})/g;

/** A character that was read: where it stands in the text read, and its place in the source. */
type ReadLetter = TextRange & Readonly<{ at: number }>;

export type LettersRead = Readonly<{
  text: string;
  /** A range of `text` as a range of the source. */
  sourceOf: (range: TextRange) => TextRange;
}>;

export function readEscapedLetters(source: string): LettersRead {
  return readAs({ source, written: ESCAPED_LETTER });
}

/** The escaped letters and signs read as one character each, as patterns are searched. */
export function readEscapedCharacters(source: string): LettersRead {
  return readAs({ source, written: ESCAPED_CHARACTER });
}

/** The escaped letters read and each run of whitespace as one space, as names are searched. */
export function readLettersAndSpaces(source: string): LettersRead {
  return readAs({ source, written: LETTER_OR_RUN });
}

/** Each match of `written` as one character: the letter or sign its groups hold, or a space. */
function readAs({ source, written }: { source: string; written: RegExp }): LettersRead {
  const letters: ReadLetter[] = [];
  let text = "";
  let from = 0;
  for (const match of source.matchAll(written)) {
    const end = match.index + match[0].length;
    const [, digits, sign = " "] = match;
    text += source.slice(from, match.index);
    letters.push({ at: text.length, start: match.index, end });
    text += digits === undefined ? sign : String.fromCharCode(Number.parseInt(digits, 16));
    from = end;
  }
  if (letters.length === 0) return { text: source, sourceOf: ({ start, end }) => ({ start, end }) };
  text += source.slice(from);
  const placeOf = (at: number): TextRange => {
    const last = letters[lastUpTo({ letters, at })];
    if (last?.at === at) return last;
    const start = last ? last.end + at - last.at - 1 : at;
    return { start, end: start + 1 };
  };
  return {
    text,
    sourceOf: ({ start, end }) => ({ start: placeOf(start).start, end: placeOf(end - 1).end }),
  };
}

/** The index of the last letter that stands at `at` or before it; -1 for none. */
function lastUpTo({ letters, at }: { letters: readonly ReadLetter[]; at: number }): number {
  let low = 0;
  let high = letters.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((letters[middle]?.at ?? 0) <= at) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
