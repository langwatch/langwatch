/**
 * The words of a text that could be a person's name, for the parts the model gave no answer
 * for. When unsure a word counts as a name: hiding too much is accepted, missing one is not.
 */
import { redactionMarkerRanges } from "@langwatch/redaction";

import { coveringIn } from "./covering-ranges.rules.ts";
import { readEscapedLetters } from "./pii-escaped-letters.rules.ts";
import { findNames, searchedSpellingsOf, type TextRange } from "./pii-name-rule.rules.ts";
import { LETTERS, NOUN_ENDING, ORDINARY_WORDS, UNCASED } from "./pii-named-patterns.rules.ts";
import { mergedRanges, readableViewOf } from "./pii-read-around.rules.ts";

/** Often written with a capital in letters and forms, and no names. */
const LABEL_WORDS: ReadonlySet<string> = new Set(ORDINARY_WORDS);

/** Small words that stand inside a name of several words. */
const INNER_WORDS = (
  "van von vom zu zum zur der den dem de del della dello degli dei di da das do dos du des la " +
  "las le los el al ul ter ten te op in 't bin ibn bint abu ben bar af av y e i st saint san"
).split(" ");
const INNER: ReadonlySet<string> = new Set(INNER_WORDS);
/** The ones that may also open a name, so they are hidden with it. */
const OPENING_WORDS: ReadonlySet<string> = new Set(
  "van von vom ter ten bin ibn bint abu".split(" "),
);

const REST = `[${LETTERS}'’]{0,79}`;
const NO_LETTER_BEFORE = `(?<![a-z])(?<![${LETTERS}])`;
/** Words with a capital, and small words that may stand inside a name: the others end a name. */
const CAPITAL_OR_INNER_WORD = new RegExp(
  `(?:[A-Z]|(?![a-zß-öø-ÿ${UNCASED}])[\\p{Lu}\\p{Lt}])${REST}(?:-${REST}){0,8}|` +
    `${NO_LETTER_BEFORE}(?:a[lndrst]|el|ash|ibn|ben|de|le|la)-` +
    `(?=\\p{Lu})${REST}(?:-${REST}){0,4}|` +
    `${NO_LETTER_BEFORE}(?:${INNER_WORDS.join("|")})(?![${LETTERS}'’-])`,
  "gu",
);
const ANY_WORD = new RegExp(
  `[${LETTERS}${UNCASED}][${LETTERS}${UNCASED}'’]{0,79}(?:-${REST}){0,8}`,
  "gu",
);
const SMALL_WORD = new RegExp(
  `(?<![A-Z./\\\\#=%&@_0-9-])${NO_LETTER_BEFORE}(?=\\p{Ll})${REST}` +
    `(?![${LETTERS}0-9_@/\\\\=-]|\\.[${LETTERS}0-9])`,
  "gu",
);
const NOUN = new RegExp(`^[${LETTERS}]{3,40}${NOUN_ENDING}$`, "u");
const CAPITAL = /^[\p{Lu}\p{Lt}]/u;
const UNCASED_START = new RegExp(`^[${UNCASED}]`, "u");
const PART_OF_IDENTIFIER_BEFORE = /[\p{N}_@#/]$/u;
const PART_OF_IDENTIFIER_AFTER = /^(?:[_@\p{N}]|\.\p{Ll}{2})/u;
const CAMEL_CASE = /^(?!Ma?c|D[ei]|L[ae]|Fitz|V[ao]n|[AE]l|O['’])\p{Lu}?\p{Ll}{1,40}\p{Lu}\p{Ll}/u;
const INITIAL = /^\p{Lu}\p{M}{0,2}$/u;
const SMALL_ARTICLE_START = /^\p{Ll}{2,3}-\p{Lu}/u;
/** Between two words of one name: a space or two, a dot of an initial, a hyphen. */
const BETWEEN_NAMES = /^(?:\.?[  ]{1,2}|\.|\.-)$/u;
const GENITIVE = /['’][sS]?$/u;

/** Words with which people say or ask who somebody is, also before a name in small letters. */
const INTRODUCTION = [
  "name(?:['’]s| is)|naam is|name ist|it['’]s|this is|i['’]m|i am|ik ben|ich bin|je suis",
  "m['’]appelle|me llamo|soy|mi chiamo|sono|me chamo|sou",
  "(?:order|account|file|claim|policy|booking) of|_name[\"']?\\s?[:=]\\s?[\"']?",
].join("|");
const INTRODUCED_IN_SMALL_LETTERS = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${INTRODUCTION})\\s{0,2}` +
    "(?=((?:\\p{Ll}[\\p{Ll}\\p{M}'’-]{1,40}[ ]?){1,6}))",
  "giu",
);
const NOT_INTRODUCED: ReadonlySet<string> = new Set(
  (
    "a an the not so very just my your our his her their going looking trying writing calling " +
    "working interested sorry happy glad sure here there from and or but with in on at for to of " +
    "about een het niet op bezig ein eine nicht auf un une uno una pas ici en aqui aquí não no non"
  ).split(" "),
);

const wordIn = (word: string) => word.normalize("NFC").toLowerCase();

/** The words a text writes in small letters, without parts of paths, handles or addresses. */
export function lowerCaseWordsOf(view: string): ReadonlySet<string> {
  const words = new Set<string>();
  for (const [word] of view.matchAll(SMALL_WORD)) words.add(word.normalize("NFC"));
  return words;
}

type Word = TextRange & Readonly<{ word: string; small: string }>;
type Reading = Readonly<{ text: string; small: ReadonlySet<string> }>;

function wordsOf({
  text,
  start,
  end,
  expression = CAPITAL_OR_INNER_WORD,
}: TextRange & { text: string; expression?: RegExp }): Word[] {
  const words: Word[] = [];
  expression.lastIndex = start;
  for (
    let match = expression.exec(text);
    match && match.index < end;
    match = expression.exec(text)
  ) {
    const word = match[0].replace(GENITIVE, "");
    if (word === "") continue;
    words.push({ word, small: wordIn(word), start: match.index, end: match.index + word.length });
  }
  return words;
}

function isInIdentifier({ text, word }: { text: string; word: Word }): boolean {
  return (
    CAMEL_CASE.test(word.word) ||
    PART_OF_IDENTIFIER_BEFORE.test(text.slice(Math.max(0, word.start - 1), word.start)) ||
    PART_OF_IDENTIFIER_AFTER.test(text.slice(word.end, word.end + 3))
  );
}

/** "Follow-Up" is ordinary when each of its parts is. */
function isLabel({ small }: Word): boolean {
  if (LABEL_WORDS.has(small) || NOUN.test(small)) return true;
  return small.includes("-") && small.split("-").every((part) => LABEL_WORDS.has(part));
}

type Standing = "name" | "either" | "inner" | "label" | "none";
type Standard = Readonly<{ word: Word; standing: Standing }>;

function standingOf({ text, small }: Reading, word: Word): Standing {
  if (INNER.has(word.small)) return "inner";
  if (!CAPITAL.test(word.word)) return SMALL_ARTICLE_START.test(word.word) ? "name" : "none";
  if (isInIdentifier({ text, word })) return "none";
  if (INITIAL.test(word.word) && text[word.end] === ".") return "either";
  if (isLabel(word)) return "label";
  return small.has(word.small) ? "either" : "name";
}

/** The longest short form, as in "Dr. Brandt"; the full stop of a longer word ends a sentence. */
const LONGEST_SHORT_FORM = 3;

function isClose({ text, before, word }: { text: string; before?: Word; word: Word }): boolean {
  if (before === undefined || word.start - before.end > 3) return false;
  const gap = text.slice(before.end, word.start);
  if (/^\.\s/.test(gap) && before.word.length > LONGEST_SHORT_FORM) return false;
  return BETWEEN_NAMES.test(gap);
}

/** May stand first in a name: any part of it, or "Van", "La" and "Al" with a capital. */
const mayOpen = ({ word, standing }: Standard) =>
  standing === "inner"
    ? OPENING_WORDS.has(word.small) || CAPITAL.test(word.word)
    : standing === "name" || standing === "either";

/**
 * The name in a row of words, from the first that may open it to the last that is a name.
 * One label word right after it goes along, as in "Ada Short" or "Karel III".
 */
function nameInRow(row: readonly Standard[]): TextRange[] {
  if (!row.some(({ standing }) => standing === "name")) return [];
  const isName = ({ standing }: Standard) => standing === "name" || standing === "either";
  const first = row.findIndex(mayOpen);
  const last = row.findLastIndex(isName);
  const next = row[last + 1];
  const isWholeWithNext = next !== undefined && row.length === last + 2;
  const [start, end] = [row[first]?.word, (isWholeWithNext ? next : row[last])?.word];
  return start && end ? [{ start: start.start, end: end.end }] : [];
}

function namesAmong({ reading, words }: { reading: Reading; words: readonly Word[] }): TextRange[] {
  const names: TextRange[] = [];
  let row: Standard[] = [];
  let hasName = false;
  const close = () => {
    names.push(...nameInRow(row));
    row = [];
    hasName = false;
  };
  for (const word of words) {
    const standing = standingOf(reading, word);
    const before = row.at(-1);
    if (!isClose({ text: reading.text, before: before?.word, word })) close();
    if (standing === "none") close();
    else if (standing !== "label" || hasName) {
      row.push({ word, standing });
      hasName ||= standing === "name";
    } else close();
  }
  close();
  return names;
}

/** A part without a capital word holds its name in a script that has no capitals. */
function uncasedNamesIn(part: TextRange & { text: string }): TextRange[] {
  return wordsOf({ ...part, expression: ANY_WORD }).filter(
    ({ word, small }) => UNCASED_START.test(word) && !LABEL_WORDS.has(small),
  );
}

/** "my name is ana prado": the words after it, up to the first that is no part of a name. */
function introducedNamesIn({ text, start, end }: TextRange & { text: string }): TextRange[] {
  const part = text.slice(start, end);
  return [...part.matchAll(INTRODUCED_IN_SMALL_LETTERS)].flatMap((match) => {
    const from = start + match.index + match[0].length;
    const to = from + (match[1] ?? "").length;
    const words = wordsOf({ text, start: from, end: to, expression: ANY_WORD });
    const stop = words.findIndex(
      ({ small }) => NOT_INTRODUCED.has(small) || LABEL_WORDS.has(small),
    );
    const [first, last] = [words[0], words.slice(0, stop < 0 ? undefined : stop).at(-1)];
    return first && last ? [{ start: first.start, end: last.end }] : [];
  });
}

type Read = ReturnType<typeof readEscapedLetters>;

/** The first place in the read text for which `isReached` holds, which stays so after it. */
function firstPlace({ length, isReached }: { length: number; isReached: (at: number) => boolean }) {
  let [low, high] = [0, length];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (isReached(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The parts of the original text, as places in the text with its escaped letters read. */
function partsOf({
  read,
  within,
  length,
}: {
  read: Read;
  within: readonly TextRange[];
  length: number;
}): readonly TextRange[] {
  if (read.text.length === length) return within;
  const sourceAt = (at: number) => read.sourceOf({ start: at, end: at + 1 });
  const placeOf = (isReached: (at: number) => boolean) =>
    firstPlace({ length: read.text.length, isReached });
  return within.map(({ start, end }) => ({
    start: placeOf((at) => sourceAt(at).end > start),
    end: placeOf((at) => sourceAt(at).start >= end),
  }));
}

/** What could be a name in `within`, and every other place where the same name stands. */
export function likelyNamesIn({
  text,
  within,
  known = [],
}: {
  text: string;
  within: readonly TextRange[];
  /** Names of `text` found by the words around them, as "Mia" in "Dear Mia,". */
  known?: readonly TextRange[];
}): TextRange[] {
  if (within.length === 0) return [];
  const readText = readEscapedLetters(readableViewOf(text));
  const { text: read, sourceOf } = readText;
  const reading: Reading = { text: read, small: lowerCaseWordsOf(read) };
  const parts = partsOf({ read: readText, within: mergedRanges(within), length: text.length });
  const names = parts.flatMap((part) => {
    const words = wordsOf({ text: read, ...part });
    return [
      ...namesAmong({ reading, words }),
      ...uncasedNamesIn({ text: read, ...part }),
      ...introducedNamesIn({ text: read, ...part }),
    ];
  });
  const spellings = new Set(
    [
      ...names.map(({ start, end }) => read.slice(start, end)),
      ...known.map(({ start, end }) => readEscapedLetters(text.slice(start, end)).text),
    ].flatMap(searchedSpellingsOf),
  );
  const isOrdinary = (word: string) =>
    reading.small.has(wordIn(word)) || LABEL_WORDS.has(wordIn(word));
  const elsewhere = findNames({ text: read, names: [...spellings].filter((w) => !isOrdinary(w)) });
  const isInMarker = coveringIn(redactionMarkerRanges(text));
  return mergedRanges(
    [...[...names, ...elsewhere].map(sourceOf), ...known].filter((range) => !isInMarker(range)),
  );
}
