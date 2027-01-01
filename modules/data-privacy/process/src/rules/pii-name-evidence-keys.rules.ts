/**
 * The evidence of one word as keys of the weight table: its lists, its shape, the words around it.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { EVERYDAY } from "./pii-name-code.rules.ts";
import { type CueKind, PERSON_KEY_WORDS, PLACE_KEY_WORDS } from "./pii-name-cue-words.rules.ts";
import { isSentenceEnd, isShortSurname, type NameToken } from "./pii-name-tokens.rules.ts";

const PERSON_KEY = new RegExp(`(?:^|["_. -])(?:${PERSON_KEY_WORDS.join("|")})s?\\\\*"`);
const PLACE_KEY = new RegExp(PLACE_KEY_WORDS.join("|"));

/** What starts a sentence, a list item, a cell or a quote before a word. */
const FRESH_START = /^$|[.!?:;\n\r•*|"“”«»„[\]{}()<>#=\\]|\s[-–—]\s|^\s*[-–—'‘]\s?$/;
const NEIGHBOUR_GAP = /^(?:[ \u00a0]|-|\. ?|, )$/;

/** Countries written as their code. */
export const COUNTRY_CODES: ReadonlySet<string> = new Set("UK USA US UAE EU NZ".split(" "));

export const REGION_CODES: ReadonlySet<string> = new Set([
  ..."AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(
    " ",
  ),
  ...COUNTRY_CODES,
]);

/** Capitalised words in a row: its length, its ordinary words, any listed name. */
export type Run = Readonly<{
  /** Where the row starts, or the sentence of the word inside it. */
  first: number;
  length: number;
  ordinary: number;
  hasName: boolean;
}>;

export const NO_RUN: Run = { first: -1, length: 0, ordinary: 0, hasName: false };

export type Reading = Readonly<{
  text: string;
  tokens: readonly NameToken[];
  /** Words the text also writes in small letters. */
  small: ReadonlySet<string>;
  runs: readonly Run[];
  /** 1 for the first word of a listed place of several words, 2 for the rest of it. */
  phrases: Uint8Array;
}>;

export type Cues = Readonly<{ nearest: CueKind; second: CueKind }>;

const LABEL_GAP = /^\s*[:=]\s*$/;

/**
 * A field label in capitals, the "AGE" of "NAME: JOHN DOE AGE: 42": it starts the next field, so
 * it is no neighbour of the name before it and no part of its row of capitals.
 */
export function isFieldLabel({
  tokens,
  at,
}: {
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  return tokens[at]?.shape === "capitals" && LABEL_GAP.test(tokens[at + 1]?.gap ?? "");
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

export function evidenceOf({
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
    ordinary === EVERYDAY &&
    previous !== undefined &&
    isSentenceEnd({ before: previous, first: tokens[at - 2], gap });
  const left = isApart ? "_" : neighbourOf({ token: previous, gap });
  // Nor does the next sentence of a short surname no list knows: "John Doe. Julia called".
  const isLast =
    isShortSurname({ word: token, first: previous }) &&
    isSentenceEnd({ before: token, first: previous, gap: next?.gap ?? "" });
  const right =
    isLast || isFieldLabel({ tokens, at: at + 1 })
      ? "_"
      : neighbourOf({ token: next, gap: next?.gap });
  const farLeft = left === "_" ? "_" : neighbourOf({ token: tokens[at - 2], gap: previous?.gap });
  const farRight =
    right === "_" || isFieldLabel({ tokens, at: at + 2 })
      ? "_"
      : neighbourOf({ token: tokens[at + 2], gap: tokens[at + 2]?.gap });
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

/** Whether a JSON key names a place: "city", "country", "shipping_city". */
const PLACE_KEY_TERMS: ReadonlySet<string> = new Set(PLACE_KEY_WORDS);

/** A field named with a place word as a whole word: "city", "shipping_city", "shippingCity". */
export function isPlaceKey({ key, name }: { key: string; name: string }): boolean {
  if (keyKindOf(key) !== "place") return false;
  const words = name
    .replaceAll(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .match(/\p{L}+/gu);
  return (words ?? []).some((word) => PLACE_KEY_TERMS.has(word));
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
