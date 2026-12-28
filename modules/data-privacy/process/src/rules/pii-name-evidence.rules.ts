import { isIdentifierKey, isInIdentifier, isWholeValue } from "./pii-identifiers.rules.ts";
/**
 * What speaks for and against each word of a text being a name or a place: the word, the words
 * beside it and where it stands. Each piece of evidence is a key of the weight table.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import {
  BE_WORDS,
  CONTRACTED_WORDS,
  type CueKind,
  PERSON_KEY_WORDS,
  PLACE_KEY_WORDS,
  SELF_WORDS,
} from "./pii-name-cue-words.rules.ts";
import { isSentenceEnd, type NameToken, nameTokensOf } from "./pii-name-tokens.rules.ts";
import { isPlacePhrase, startsPlacePhrase } from "./pii-name-words.rules.ts";

/** A word and its evidence; none for a word that cannot be a name where it stands. */
export type WordEvidence = Readonly<{ token: NameToken; evidence: readonly string[] }>;

const JSON_KEY = /(?<!\\)\\*"([\p{L}\p{M}\p{N}_ .-]{1,80}?)\\*"\s{0,3}:/gu;
const PERSON_KEY = new RegExp(`(?:^|["_. -])(?:${PERSON_KEY_WORDS.join("|")})s?\\\\*"`);
const PLACE_KEY = new RegExp(PLACE_KEY_WORDS.join("|"));

/** What starts a sentence, a list item, a cell or a quote before a word. */
const FRESH_START = /^$|[.!?:;\n\r•*|"“”«»„[\]{}()<>#=\\]|\s[-–—]\s|^\s*[-–—'‘]\s?$/;
const CUE_GAP = /^[ :"\\'“„«,.\n*-]{0,6}$/;
const RUN_GAP = /^(?: |-|\. ?)$/;
const NEIGHBOUR_GAP = /^(?:[ \u00a0]|-|\. ?|, )$/;
const CONTRACTION = new RegExp(`^(?:${CONTRACTED_WORDS.join("|")})['’]`);
const BE = new RegExp(`^(?:${BE_WORDS.join("|")})$`);
const SELF = new RegExp(`^(?:${SELF_WORDS.join("|")})$`);

const REGION_CODES: ReadonlySet<string> = new Set(
  "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC UK USA US UAE EU NZ".split(
    " ",
  ),
);

/** The most ordinary a word can be: "she", "was", "late". */
const EVERYDAY = 3;

/** Capitalised words in a row: its length, its ordinary words, any listed name. */
type Run = Readonly<{
  /** Where the row starts, or the sentence of the word inside it. */
  first: number;
  length: number;
  ordinary: number;
  hasName: boolean;
}>;

const NO_RUN: Run = { first: -1, length: 0, ordinary: 0, hasName: false };

type Reading = Readonly<{
  text: string;
  tokens: readonly NameToken[];
  /** Words the text also writes in small letters. */
  small: ReadonlySet<string>;
  runs: readonly Run[];
  /** 1 for the first word of a listed place of several words, 2 for the rest of it. */
  phrases: Uint8Array;
}>;

/** Every word of the text that could be a name or a place, with its evidence. */
export function nameEvidenceIn(text: string): WordEvidence[] {
  const tokens = nameTokensOf(text);
  const small = new Set(tokens.filter(({ shape }) => shape === "small").map(({ lower }) => lower));
  const reading = { text, tokens, small, runs: runsOf(tokens), phrases: phrasesOf(tokens) };
  const keyAt = jsonKeysOf(text);
  const words: WordEvidence[] = [];
  let smallCue: SmallWordCue = "no name";
  tokens.forEach((token, at) => {
    const place = keyAt(token.start);
    const cues = cuesBefore({ tokens, at });
    if (token.shape === "small") smallCue = smallNameCue({ reading, at, cues, before: smallCue });
    else smallCue = "no name";
    const canBeName = token.shape === "small" ? smallCue !== "no name" : isWrittenAsName(token);
    if (place.isKey || !canBeName || isInCode({ text, tokens, at })) return;
    const isIdentifier = isPartOfIdentifier({ text, token, isIdentifierValue: place.isIdentifier });
    if (isIdentifier && !isFullName({ tokens, at })) return;
    const runCue = smallCue === "no name" ? runCueOf({ reading, at }) : smallCue;
    if (isKnownOtherwise({ reading, at, runCue })) return;
    words.push({ token, evidence: evidenceOf({ reading, at, key: place.key, cues, runCue }) });
  });
  return words;
}

function isPartOfIdentifier({
  text,
  token: { start, end, shape },
  isIdentifierValue,
}: {
  text: string;
  token: NameToken;
  /** Whether the JSON key before the word says its value is an identifier. */
  isIdentifierValue: boolean;
}): boolean {
  const isSmall = shape === "small";
  if (isSmall && isIdentifierValue && isWholeValue({ text, start, end })) return true;
  return isInIdentifier({ text, start, end, isSmall });
}

function isWrittenAsName({ shape, lower }: NameToken): boolean {
  if (["number", "inner-capital", "uncased"].includes(shape)) return false;
  return !CONTRACTION.test(lower);
}

/**
 * A weekday, a month or a product that stands with no name beside it: "June", "Claude", "Python".
 * "April Jones" and "My name is Claude" stay possible names.
 */
function isKnownOtherwise({
  reading: { tokens, runs },
  at,
  runCue,
}: {
  reading: Reading;
  at: number;
  runCue: CueKind;
}): boolean {
  const token = tokens[at];
  if (!token || !isDateOrProduct(token) || isFullName({ tokens, at })) return false;
  return !["named", "title", "greeting"].includes(runCue) && !(runs[at] ?? NO_RUN).hasName;
}

function isDateOrProduct({ cue }: NameToken): boolean {
  return cue === "calendar" || cue === "term";
}

/** Part of an identifier, an address on the web, a path or a call: "John_id", "a.Brown", "Map(". */
function isInCode({
  text,
  tokens,
  at,
}: {
  text: string;
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  const token = tokens[at];
  if (!token) return true;
  const after = text[token.end] ?? "";
  const before = text[token.start - 1] ?? "";
  if (/[_@/$\d]/.test(after) || /[_@/$\d]/.test(before)) return true;
  if (after === "\\" && !isFullName({ tokens, at })) return true;
  if (after === "(") return true;
  if (after === "." && /[\p{L}\d]/u.test(text[token.end + 1] ?? ""))
    return token.shape !== "initial" && !startsSentence({ text, tokens, at: at + 1 });
  const isAfterDot = before === "." && /[\p{L}\d]/u.test(text[token.start - 2] ?? "");
  if (!isAfterDot || tokens[at - 1]?.shape === "initial") return false;
  return token.facts.ordinary === EVERYDAY || !startsSentence({ text, tokens, at });
}

/** "late.She was": a sentence with no space before it, not the "Client" of "User.Client". */
function startsSentence({
  text,
  tokens,
  at,
}: {
  text: string;
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  const [last, first, second] = [tokens[at - 1], tokens[at], tokens[at + 1]];
  if (!last || !first || first.shape !== "capitalised" || text[first.end] !== " ") return false;
  if (isFullName({ tokens, at: at - 1 })) return true;
  if (second?.shape !== "small") return false;
  return [last, first].some(({ facts, shape }) => facts.ordinary === EVERYDAY && shape !== "camel");
}

/** Whether a word is the first name or the surname of a full name. */
function isFullName({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const [left, token, right] = [tokens[at - 1], tokens[at], tokens[at + 1]];
  if (!token) return false;
  if (left && isNamePair({ left, right: token })) return true;
  return !!right && isNamePair({ left: token, right });
}

/** A common first name and a common surname beside each other, in either order. */
export function isNamePair({ left, right }: { left: NameToken; right: NameToken }): boolean {
  if (!/^[ -]$/.test(right.gap)) return false;
  if (![left, right].every(({ shape }) => shape.startsWith("capital"))) return false;
  const [a, b] = [left.facts, right.facts];
  // A product may be a first name beside a surname, "Claude Moreau", and is no surname itself.
  const isGivenFirst = a.given >= 2 && b.surname >= 2 && right.cue !== "term";
  return isGivenFirst || (a.surname >= 2 && b.given >= 2 && left.cue !== "term");
}

/** The JSON key before each place of a text, asked in order, and whether it is inside a key. */
export function jsonKeysOf(
  text: string,
): (at: number) => { isKey: boolean; key: string; isIdentifier: boolean } {
  const keys = Array.from(text.matchAll(JSON_KEY), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    key: match[0].toLowerCase(),
  }));
  let next = 0;
  let key = "";
  let isIdentifier = false;
  return (at) => {
    for (let found = keys[next]; found && found.end <= at; found = keys[next]) {
      key = found.key;
      const before = text.slice(Math.max(0, found.start - 32), found.start);
      isIdentifier = isIdentifierKey({ key, before });
      next += 1;
    }
    return { isKey: (keys[next]?.start ?? Number.POSITIVE_INFINITY) <= at, key, isIdentifier };
  };
}

function runsOf(tokens: readonly NameToken[]): Run[] {
  const runs: Run[] = tokens.map(() => NO_RUN);
  let first = 0;
  while (first < tokens.length) {
    let end = first;
    while (isInRun({ token: tokens[end], isFirst: end === first })) end += 1;
    const members = tokens.slice(first, end);
    const ordinary = members.filter(({ kind }) => kind === "o").length;
    const hasName = members.some((word) => !isDateOrProduct(word) && "GSg".includes(word.kind));
    const run = { length: members.length, ordinary, hasName };
    let start = first;
    for (const [index, { gap }] of members.entries()) {
      const before = members[index - 1];
      if (before && isSentenceEnd({ before, gap })) start = first + index;
      runs[first + index] = { ...run, first: start };
    }
    first = Math.max(end, first + 1);
  }
  return runs;
}

function isInRun({ token, isFirst }: { token: NameToken | undefined; isFirst: boolean }): boolean {
  if (!token || ["small", "uncased", "number", "inner-capital"].includes(token.shape)) return false;
  return isFirst || RUN_GAP.test(token.gap);
}

/** The listed places of two to four words that a text writes with a capital. */
function phrasesOf(tokens: readonly NameToken[]): Uint8Array {
  const phrases = new Uint8Array(tokens.length);
  tokens.forEach((token, first) => {
    if (token.shape === "small" || !startsPlacePhrase(token.lower)) return;
    let words = token.lower;
    for (let at = first + 1; at < first + 4; at += 1) {
      const next = tokens[at];
      if (!next || !/^[ -]$/.test(next.gap)) return;
      words += " " + next.lower;
      if (!isPlacePhrase(words)) continue;
      phrases[first] = Math.max(phrases[first] ?? 0, 1);
      phrases.fill(2, first + 1, at + 1);
    }
  });
  return phrases;
}

type Cues = Readonly<{ nearest: CueKind; second: CueKind }>;

function cuesBefore({ tokens, at }: { tokens: readonly NameToken[]; at: number }): Cues {
  const before = tokens[at - 1];
  if (!before || !CUE_GAP.test(tokens[at]?.gap ?? "")) return { nearest: "", second: "" };
  // "am" names a place in "am Markt", not in "I am".
  const isWhoSomebodyIs = before.cue === "place" && saysWhoBefore({ tokens, at });
  return {
    nearest: isWhoSomebodyIs ? "" : before.cue,
    second: before.gap === " " ? (tokens[at - 2]?.cue ?? "") : "",
  };
}

/** "this is", "I am": the words before \`at\` say who somebody is. */
function saysWhoBefore({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const before = tokens[at - 1]?.lower ?? "";
  if (/^it['’]s$/.test(before)) return true;
  return BE.test(before) && SELF.test(tokens[at - 2]?.lower ?? "");
}

type SmallWordCue = CueKind | "no name";

/**
 * The cue under which a word in small letters may be a name: the word is a listed name and nothing
 * else, a cue says a name follows, or it goes on from such a word.
 */
function smallNameCue({
  reading: { tokens },
  at,
  cues,
  before,
}: {
  reading: Reading;
  at: number;
  cues: Cues;
  /** What the word before this one, also in small letters, was found under. */
  before: SmallWordCue;
}): SmallWordCue {
  const token = tokens[at];
  if (!token || token.lower.length < 3) return "no name";
  const { given, surname, ordinary, capital } = token.facts;
  const isPlainWord = token.cue !== "" || ordinary >= 2;
  const isAfterCue = [cues.nearest, cues.second].includes("named") || saysWhoBefore({ tokens, at });
  if (isAfterCue && CUE_GAP.test(token.gap) && !isPlainWord && capital < 2) {
    return before === "no name" ? "named" : before;
  }
  if ((given >= 2 || surname >= 2) && ordinary === 0) {
    return before === "no name" ? cues.nearest : before;
  }
  return token.gap === " " && !isPlainWord ? before : "no name";
}

/** The cue before the row of capitalised words this one is in. */
function runCueOf({ reading: { tokens, runs }, at }: { reading: Reading; at: number }): CueKind {
  const { first } = runs[at] ?? NO_RUN;
  if (first <= 0) return "";
  const { nearest, second } = cuesBefore({ tokens, at: first });
  if (nearest !== "") return nearest;
  const isJoined = CUE_GAP.test(tokens[first]?.gap ?? "");
  return isJoined && saysWhoBefore({ tokens, at: first }) ? "named" : second;
}

/** The kind of the word beside another, "_" for none, with a mark for small letters and commas. */
function neighbourOf({
  token,
  gap,
}: {
  token: NameToken | undefined;
  gap: string | undefined;
}): string {
  if (!token || gap === undefined || !NEIGHBOUR_GAP.test(gap)) return "_";
  return (token.shape === "small" ? "l" : "") + token.kind + (gap.includes(",") ? "," : "");
}

function evidenceOf({
  reading,
  at,
  key,
  cues,
  runCue,
}: {
  reading: Reading;
  at: number;
  key: string;
  cues: Cues;
  runCue: CueKind;
}): string[] {
  const { text, tokens, small, runs, phrases } = reading;
  const token = tokens[at];
  if (!token) return [];
  const { shape, facts, lower, gap } = token;
  const { given, surname, place, ordinary, capital, isInflected } = facts;
  const previous = tokens[at - 1];
  const next = tokens[at + 1];
  const script = shape === "small" ? "l" : "";
  const kind = script + token.kind;
  const usual = `o${ordinary}c${capital}`;
  const isFresh = previous === undefined || FRESH_START.test(gap);
  const isAlsoSmall = shape !== "small" && small.has(lower);
  const run = runs[at] ?? NO_RUN;
  // The name that ends the sentence before says no more of "The" or "She".
  const isApart =
    ordinary === EVERYDAY && previous !== undefined && isSentenceEnd({ before: previous, gap });
  const left = isApart ? "_" : neighbourOf({ token: previous, gap });
  const right = neighbourOf({ token: next, gap: next?.gap });
  const farLeft = left === "_" ? "_" : neighbourOf({ token: tokens[at - 2], gap: previous?.gap });
  const farRight =
    right === "_" ? "_" : neighbourOf({ token: tokens[at + 2], gap: tokens[at + 2]?.gap });
  const after = text[token.end] ?? "";
  const evidence = [
    "word",
    `shape ${shape}`,
    `shape ${shape} ${kind}`,
    `given ${script}${given} ${usual}`,
    `surname ${script}${surname} ${usual}`,
    `place ${script}${place} ${usual}`,
    `lists ${script}${given}${surname}${place}`,
    `fresh ${isFresh} ${kind}`,
    `also small ${isAlsoSmall} ${kind}`,
    `length ${script}${Math.min(lower.length, 4)}`,
    `right ${kind} ${right}`,
    `left ${kind} ${left}`,
    `far right ${kind} ${farRight}`,
    `far left ${kind} ${farLeft}`,
    `between ${left} ${kind} ${right}`,
    `cue ${kind} ${cues.nearest}`,
    `second cue ${kind} ${cues.second}`,
    `run cue ${kind} ${runCue}`,
    `run ${Math.min(run.length, 5)} ${Math.min(run.ordinary, 3)} ${kind}`,
    `phrase ${phrases[at] ?? 0}${script}`,
    `key ${keyKindOf(key)} ${kind} ${isFresh}`,
    `then ${afterKindOf(after)}${script}`,
    `inflected ${isInflected} ${kind}`,
  ];
  return [...evidence, ...rareEvidenceOf({ text, token, previous, next, kind })];
}

/** What only some words have: a cue of their own, a number or a street beside them, an ending. */
function rareEvidenceOf({
  text,
  token,
  previous,
  next,
  kind,
}: {
  text: string;
  token: NameToken;
  previous: NameToken | undefined;
  next: NameToken | undefined;
  kind: string;
}): string[] {
  const { shape, lower, gap, facts } = token;
  const evidence: string[] = [];
  if (token.cue !== "") evidence.push(`own cue ${token.cue} ${shape}`);
  if (next?.shape === "number" && /^,? ?$/.test(next.gap)) evidence.push(`number next ${kind}`);
  if (previous?.shape === "number" && /^,? ?$/.test(gap)) evidence.push(`number before ${kind}`);
  if (next?.cue === "street" && next.gap === " ") evidence.push(`street next ${kind}`);
  if (next?.cue === "company" && /^[ -]$/.test(next.gap)) evidence.push(`company next ${kind}`);
  if (/^\s*:/.test(text.slice(token.end, token.end + 3))) evidence.push(`colon next ${kind}`);
  if (shape === "capitalised" && lower.length >= 5) {
    evidence.push(`ending ${facts.isInflected ? "?" : token.kind} ${lower.slice(-3)}`);
  }
  return [...evidence, ...regionEvidenceOf({ token, previous, next })];
}

/** "TX" after a city and before a post code. */
function regionEvidenceOf({
  token: { shape, word, gap },
  previous,
  next,
}: {
  token: NameToken;
  previous: NameToken | undefined;
  next: NameToken | undefined;
}): string[] {
  if (shape !== "capitals" || !REGION_CODES.has(word)) return [];
  const isAfterComma = /^, ?$/.test(gap);
  return [`region ${isAfterComma} ${previous?.kind === "P"} ${next?.shape === "number"}`];
}

function keyKindOf(key: string): string {
  if (key === "") return "none";
  if (PERSON_KEY.test(key)) return "person";
  return PLACE_KEY.test(key) ? "place" : "other";
}

function afterKindOf(after: string): string {
  if (/[,.:;!?)"'\n]/.test(after)) return after === "\n" ? "line" : after;
  return after === " " ? "space" : "other";
}
