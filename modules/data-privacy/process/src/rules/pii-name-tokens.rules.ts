/**
 * A text as the words the local name check reads, each with its shape, what the lists know of it
 * and the kind of word it is beside a name: a title, a greeting, a street word.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { CUE_WORDS, type CueKind, INNER_CAPITAL_STARTS } from "./pii-name-cue-words.rules.ts";
import { type NameFacts, nameFactsOf } from "./pii-name-words.rules.ts";

/** How a word is written. A script without capitals is "uncased". */
export type WordShape =
  | "capitalised"
  | "capitals"
  | "initial"
  | "small"
  | "inner-capital"
  | "camel"
  | "uncased"
  | "number";

export type NameToken = Readonly<{
  start: number;
  end: number;
  word: string;
  lower: string;
  shape: WordShape;
  facts: NameFacts;
  /** One letter for what the lists make of the word: G first name, S surname, P place, o other. */
  kind: string;
  cue: CueKind;
  /** The text between the word before and this one. */
  gap: string;
}>;

/** A word in several lists is the first of these. */
const CUE_ORDER = [
  "title",
  "greeting",
  "named",
  "calendar",
  "term",
  "speech",
  "place",
  "article",
  "company",
  "street",
] as const;

const CUES: ReadonlyMap<string, CueKind> = new Map(
  CUE_ORDER.toReversed().flatMap((cue) =>
    CUE_WORDS[cue].split(" ").map((word) => [word, cue] as const),
  ),
);

const WORD = /[\p{L}\p{M}]+(?:['’‑][\p{L}\p{M}]+)*|\p{N}+/gu;

/** Name particles written with a capital inside: "McDonald", "DeWitt", which are not camel case. */
const INNER_CAPITAL_NAME = new RegExp(`^(?:${INNER_CAPITAL_STARTS.join("|")})(?=\\p{Lu})`, "u");

/** The words of a text in order, numbers included. */
export function nameTokensOf(text: string): NameToken[] {
  const tokens: NameToken[] = [];
  let end = 0;
  for (const match of text.matchAll(WORD)) {
    const word = match[0];
    const lower = word.normalize("NFC").toLowerCase();
    const shape = shapeOf(word);
    const facts = nameFactsOf(shape === "number" ? "" : lower);
    const gap = text.slice(end, match.index);
    end = match.index + word.length;
    const kind = kindOf({ shape, facts });
    const cue = CUES.get(lower) ?? cueAfterApostrophe(lower);
    tokens.push({ start: match.index, end, word, lower, shape, facts, kind, cue, gap });
  }
  return tokens;
}

/** "m'appelle" says that a name follows, as "appelle" does. */
function cueAfterApostrophe(lower: string): CueKind {
  const rest = /^\p{L}['’](.+)$/u.exec(lower)?.[1] ?? "";
  return CUES.get(rest) === "named" ? "named" : "";
}

/** "J. Smith" and "St. Moritz" are one name; the full stop of "Brandt. The" ends a sentence. */
const LONGEST_SHORT_FORM = 3;

/** Whether a short word that no list knows is a surname, as it stands right after a first name. */
export function isShortSurname({
  word: { word, facts, gap },
  first,
}: {
  word: NameToken;
  first: NameToken | undefined;
}): boolean {
  if (word.length > LONGEST_SHORT_FORM || facts.given + facts.surname > 0) return false;
  return first?.kind === "G" && gap === " ";
}

/** Whether the full stop between a word and the next ends a sentence, not a short form. */
export function isSentenceEnd({
  before,
  first,
  gap,
}: {
  before: NameToken;
  /** The word before `before`. */
  first: NameToken | undefined;
  gap: string;
}): boolean {
  if (!/^\. ?$/.test(gap) || before.word.length === 1) return false;
  if (before.cue === "title" || before.cue === "street") return false;
  if (before.word.length > LONGEST_SHORT_FORM) return true;
  const { given, surname } = before.facts;
  return given + surname > 0 || isShortSurname({ word: before, first });
}

function shapeOf(word: string): WordShape {
  const first = word[0] ?? "";
  if (/^\p{N}/u.test(word)) return "number";
  if (first === first.toLowerCase()) {
    if (first === first.toUpperCase()) return "uncased";
    return /\p{Lu}/u.test(word) ? "inner-capital" : "small";
  }
  if (word.length === 1) return "initial";
  if (word === word.toUpperCase()) return "capitals";
  return /\p{Ll}\p{Lu}/u.test(word) && !INNER_CAPITAL_NAME.test(word) ? "camel" : "capitalised";
}

function kindOf({ shape, facts }: { shape: WordShape; facts: NameFacts }): string {
  const { given, surname, ordinary } = facts;
  if (shape === "number") return "N";
  if (shape === "initial") return "I";
  if (ordinary >= 2) return given >= 2 || surname >= 2 ? "a" : "o";
  return listedKindOf(facts);
}

/** The kind of a word that is not an everyday one: what the lists say it is most often. */
function listedKindOf({ given, surname, place, ordinary, capital }: NameFacts): string {
  if (given >= 2 && given >= surname) return "G";
  if (surname >= 2) return place >= 2 ? "P" : "S";
  if (place >= 1) return "P";
  if (given > 0 || surname > 0) return capital > 0 ? "d" : "g";
  return ordinary > 0 || capital > 0 ? "o" : "?";
}
