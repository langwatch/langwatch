/**
 * The PII model's name rule (saas `domain/namerule.go`) over UTF-16 offsets: "Last, First" is one
 * name, and a found name is masked everywhere in its text (ADR-207 decision 7). Its tests hold
 * this copy to the model's own cases.
 */
import { isPythonSpace } from "./python-whitespace.rules.ts";

/** A range of a text, `[start, end)` in UTF-16. */
export type TextRange = Readonly<{ start: number; end: number }>;

/** Where a searched name stands in a text. */
export type NameMatch = TextRange & Readonly<{ name: string }>;

/** Common capitalised words that are never searched as a name. */
const STOP_WORDS: ReadonlySet<string> = new Set(
  `The This That These Those And But For With From Your You Our His Her
  Their They There Here What When Where Which Who Why How Thank Thanks Hello
  Dear Best Regards Sincerely Please Yes Not All Can Could Would Will May
  June July April August Mr Mrs Ms Miss Dr Prof Sir Madam Team User Customer`.split(/\s+/),
);

// A letter is Python's `[^\W\d_]`, which also holds numerals such as "²" and "Ⅻ".
const LETTER_FIRST = /^[\p{L}\p{Nl}\p{No}]/u;
const LETTER_LAST = /[\p{L}\p{Nl}\p{No}]$/u;
const CAPITAL_FIRST = /^\p{Uppercase}/u;
const CASED_LETTER = /(?=\p{L})[\p{Uppercase}\p{Lowercase}]/u;
const NAME_WORD = /^[\p{L}'-]+$/u;
const WORD_BEFORE_COMMA = /([\p{L}\p{Nl}\p{No}]{2,30}),[ \t]*\n?$/u;
const WORD_AFTER_COMMA = /^,[ \t]*([\p{L}\p{Nl}\p{No}]{2,30})/u;

/** Code points on either side of a name in which the other half of "Last, First" may stand. */
const COMMA_WINDOW = 40;

/** Where a name starting at `at` starts with the capitalised word of a "Word, " before it. */
export function startWithWordBefore({ text, at }: { text: string; at: number }): number {
  const before = Array.from(text.slice(Math.max(0, at - 2 * COMMA_WINDOW), at));
  const match = WORD_BEFORE_COMMA.exec(before.slice(-COMMA_WINDOW).join(""));
  return match && CAPITAL_FIRST.test(match[0]) ? at - match[0].length : at;
}

/** Where a name ending at `at` ends with the capitalised word of a ", Word" after it. */
export function endWithWordAfter({ text, at }: { text: string; at: number }): number {
  const after = Array.from(text.slice(at, at + 2 * COMMA_WINDOW));
  const match = WORD_AFTER_COMMA.exec(after.slice(0, COMMA_WINDOW).join(""));
  return match && CAPITAL_FIRST.test(match[1] ?? "") ? at + match[0].length : at;
}

/** Whether a name has letters and none has a case, as in Chinese, Thai or Hindi. */
export function isUncasedName(name: string): boolean {
  return /\p{L}/u.test(name) && !CASED_LETTER.test(name);
}

/**
 * What is searched for a name the model found: an uncased name whole, from 2 characters, else
 * each capitalised word of it with 3 characters or more that is not a stop word.
 */
export function searchedNamesOf(found: string): string[] {
  const name = splitAt({ text: found, isBreak: isPythonSpace });
  const trimmed = found.slice(name[0]?.start ?? 0, name.at(-1)?.end ?? 0);
  if (isUncasedName(trimmed)) return Array.from(trimmed).length >= 2 ? [trimmed] : [];
  return splitAt({ text: trimmed, isBreak: (char) => char === "," || isPythonSpace(char) })
    .map(({ start, end }) => trimmed.slice(start, end).replace(/^[.'"()]+|[.'"()]+$/g, ""))
    .filter(
      (word) =>
        Array.from(word).length >= 3 &&
        CAPITAL_FIRST.test(word) &&
        NAME_WORD.test(word) &&
        !STOP_WORDS.has(word),
    );
}

/**
 * As `searchedNamesOf`, each also as written with separate accents ("e" and a mark), which the
 * model's rule leaves out: a name found in one text can be written either way in another.
 */
export function searchedSpellingsOf(found: string): string[] {
  const composed = found.normalize("NFC");
  const words = [...searchedNamesOf(found), ...searchedNamesOf(composed)];
  return [...new Set(words.flatMap((word) => [word, word.normalize("NFD")]))];
}

/** The runs of `text` between the characters it breaks at. */
function splitAt({
  text,
  isBreak,
}: {
  text: string;
  isBreak: (char: string) => boolean;
}): TextRange[] {
  const runs: TextRange[] = [];
  let start = 0;
  for (let at = 0; at <= text.length; at++) {
    if (at < text.length && !isBreak(text.charAt(at))) continue;
    if (at > start) runs.push({ start, end: at });
    start = at + 1;
  }
  return runs;
}

/**
 * Every place the names stand, in one pass however many names there are: a position only looks
 * up the lengths of the names that start with its two code units. A cased name matches a whole
 * word, an uncased one any characters, and a name never overlaps itself.
 */
export function findNames({ text, names }: { text: string; names: Iterable<string> }): NameMatch[] {
  const index = nameIndexOf(names);
  const matches: NameMatch[] = [];
  if (index.searched.size === 0) return matches;
  for (let start = 0; start < text.length; start++) {
    if (index.firstUnits[text.charCodeAt(start)] === 0) continue;
    matches.push(...namesStartingAt({ text, start, index }));
  }
  return matches;
}

/** The names to search: each with where its last match ended, and their lengths by first units. */
type NameIndex = Readonly<{
  searched: ReadonlyMap<string, { uncased: boolean; matchedTo: number }>;
  lengths: ReadonlyMap<string, readonly number[]>;
  firstUnits: Uint8Array;
}>;

function nameIndexOf(names: Iterable<string>): NameIndex {
  const searched = new Map<string, { uncased: boolean; matchedTo: number }>();
  const lengths = new Map<string, number[]>();
  const firstUnits = new Uint8Array(0x1_0000);
  for (const name of names) {
    searched.set(name, { uncased: isUncasedName(name), matchedTo: 0 });
    firstUnits[name.charCodeAt(0)] = 1;
    const key = name.slice(0, 2);
    const known = lengths.get(key) ?? [];
    if (!known.includes(name.length)) lengths.set(key, [...known, name.length]);
  }
  return { searched, lengths, firstUnits };
}

function namesStartingAt({
  text,
  start,
  index,
}: {
  text: string;
  start: number;
  index: NameIndex;
}): NameMatch[] {
  const matches: NameMatch[] = [];
  for (const length of index.lengths.get(text.slice(start, start + 2)) ?? []) {
    const end = start + length;
    const name = text.slice(start, end);
    const state = index.searched.get(name);
    if (!state || end > text.length || start < state.matchedTo) continue;
    if (!state.uncased && !isWholeWord({ text, start, end })) continue;
    state.matchedTo = end;
    matches.push({ name, start, end });
  }
  return matches;
}

/** Whether no letter stands right before or after the range; two code units hold any character. */
export function isWholeWord({ text, start, end }: TextRange & { text: string }): boolean {
  return (
    !LETTER_LAST.test(text.slice(Math.max(0, start - 2), start)) &&
    !LETTER_FIRST.test(text.slice(end, end + 2))
  );
}
