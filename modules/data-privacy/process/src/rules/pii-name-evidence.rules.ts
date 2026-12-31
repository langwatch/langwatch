/**
 * What speaks for and against each word of a text being a name or a place: the word, the words
 * beside it and where it stands. Each piece of evidence is a key of the weight table.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { isInIdentifier, isInValueOf, isWholeValue } from "./pii-identifiers.rules.ts";
import { isFullName, isInCode } from "./pii-name-code.rules.ts";
import {
  BE_WORDS,
  CONTRACTED_WORDS,
  type CueKind,
  SELF_WORDS,
} from "./pii-name-cue-words.rules.ts";
import {
  type Cues,
  evidenceOf,
  NO_RUN,
  type Reading,
  type Run,
} from "./pii-name-evidence-keys.rules.ts";
import { type JsonPlace, jsonKeysOf } from "./pii-name-json-keys.rules.ts";
import { isSentenceEnd, type NameToken } from "./pii-name-tokens.rules.ts";
import { isPlacePhrase, startsPlacePhrase } from "./pii-name-words.rules.ts";

/** A word and its evidence; none for a word that cannot be a name where it stands. */
export type WordEvidence = Readonly<{ token: NameToken; evidence: readonly string[] }>;

const CUE_GAP = /^[ :"\\'“„«,.\n*-]{0,6}$/;
const RUN_GAP = /^(?: |-|\. ?)$/;
const CONTRACTION = new RegExp(`^(?:${CONTRACTED_WORDS.join("|")})['’]`);
/** "O'Neill" and "D'ANGELO" are names; "DON'T" and "WE'RE" end in what a contraction ends in. */
const CAPITAL_AFTER = /^\p{L}+['’]\p{Lu}[\p{L}\p{M}]{2,}(?:['’][sS])?$/u;
const BE = new RegExp(`^(?:${BE_WORDS.join("|")})$`);
const SELF = new RegExp(`^(?:${SELF_WORDS.join("|")})$`);

/** Every word of the text that could be a name or a place, with its evidence. */
export function nameEvidenceIn({
  text,
  tokens,
}: {
  text: string;
  tokens: readonly NameToken[];
}): WordEvidence[] {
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
    if (!canBeName || isNoName({ text, tokens, at, token, place })) return;
    const runCue = smallCue === "no name" ? runCueOf({ reading, at }) : smallCue;
    if (isKnownOtherwise({ reading, at, runCue })) return;
    words.push({ token, evidence: evidenceOf({ reading, at, key: place.key, cues, runCue }) });
  });
  return words;
}

/** Whether a word is in a key, in code, in the name of a product or in an identifier. */
function isNoName({
  token,
  place,
  ...of
}: {
  text: string;
  tokens: readonly NameToken[];
  at: number;
  token: NameToken;
  place: JsonPlace;
}): boolean {
  const { text } = of;
  if (place.isKey || isInCode(of)) return true;
  if (place.isProduct && isInValueOf({ text, keyEnd: place.keyEnd, start: token.start }))
    return true;
  return isPartOfIdentifier({ text, token, place }) && !isFullName(of);
}

function isPartOfIdentifier({
  text,
  token: { start, end, shape },
  place,
}: {
  text: string;
  token: NameToken;
  /** What the JSON key before the word says its value is. */
  place: JsonPlace;
}): boolean {
  const isSmall = shape === "small";
  if (place.isThing && isInValueOf({ text, keyEnd: place.keyEnd, start })) return true;
  if (isSmall && place.isIdentifier && isWholeValue({ text, start, end })) return true;
  return isInIdentifier({ text, start, end, isSmall });
}

function isWrittenAsName({ shape, word, lower }: NameToken): boolean {
  if (["number", "inner-capital", "uncased"].includes(shape)) return false;
  return CAPITAL_AFTER.test(word) || !CONTRACTION.test(lower);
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
      const isEnd = before && isSentenceEnd({ before, first: members[index - 2], gap });
      if (isEnd) start = first + index;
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

/** "my name is", "this is": whether the words before `at` say that a name follows. */
export function isIntroduced({
  tokens,
  at,
}: {
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  if (!CUE_GAP.test(tokens[at]?.gap ?? "")) return false;
  const { nearest, second } = cuesBefore({ tokens, at });
  if (nearest === "named" || second === "named") return true;
  return tokens[at]?.facts.ordinary === 0 && saysWhoBefore({ tokens, at });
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
