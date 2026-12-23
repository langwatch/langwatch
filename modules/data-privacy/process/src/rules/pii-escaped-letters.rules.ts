/**
 * A text with its escaped letters read, so a name is one word however often JSON escaped it, and
 * its ranges placed back. Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import type { TextRange } from "./pii-name-rule.rules.ts";

const ESCAPED_LETTER = /\\{1,8}u([\da-fA-F]{4})/g;

/** A letter that was read: where it stands in the text read, and its escape in the source. */
type ReadLetter = TextRange & Readonly<{ at: number }>;

export type LettersRead = Readonly<{
  text: string;
  /** A range of `text` as a range of the source. */
  sourceOf: (range: TextRange) => TextRange;
}>;

export function readEscapedLetters(source: string): LettersRead {
  const letters: ReadLetter[] = [];
  let text = "";
  let from = 0;
  for (const match of source.matchAll(ESCAPED_LETTER)) {
    const end = match.index + match[0].length;
    text += source.slice(from, match.index);
    letters.push({ at: text.length, start: match.index, end });
    text += String.fromCharCode(Number.parseInt(match[1] ?? "", 16));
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
