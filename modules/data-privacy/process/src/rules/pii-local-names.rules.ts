/**
 * The names and places of a whole text, found in this process with word lists and a table of
 * weights, no model and no service.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { overlappingIn } from "./covering-ranges.rules.ts";
import { fullNamesIn } from "./pii-full-names.rules.ts";
import { isInValueOf } from "./pii-identifiers.rules.ts";
import { keyedNamesIn } from "./pii-keyed-names.rules.ts";
import { isInCode } from "./pii-name-code.rules.ts";
import { STREET_ENDINGS } from "./pii-name-cue-words.rules.ts";
import { isIntroduced, nameEvidenceIn, type WordEvidence } from "./pii-name-evidence.rules.ts";
import { gapAfter, joinedNames } from "./pii-name-joining.rules.ts";
import { type JsonPlace, jsonKeysOf } from "./pii-name-json-keys.rules.ts";
import type { TextRange } from "./pii-name-rule.rules.ts";
import { type NameToken, nameTokensOf } from "./pii-name-tokens.rules.ts";
import { NAME_WEIGHTS } from "./pii-name-weights.generated.ts";
import { uncasedNamesIn } from "./pii-uncased-names.rules.ts";
import { chineseNamesIn } from "./pii-unspaced-names.rules.ts";

export type LocalName = TextRange &
  Readonly<{
    entity: "PERSON" | "LOCATION";
    /** Whether a list, a cue, an address or a high score says so, not a capital letter alone. */
    isSure: boolean;
  }>;

/** For and against a word being a person, and being a place; above zero it is one. */
export type Score = Readonly<{ entity: LocalName["entity"]; value: number }>;

/** Added to every score: how much more a missed name counts than an ordinary word hidden. */
const LEAN = 1;

/** A word this sure is a name wherever else the text writes it the same way. */
const SURE = 1;

/** How far below zero a word may be when a name stands beside it, or it is a name elsewhere. */
const BESIDE_A_NAME = -1.5;

const BESIDE = /^(?: |-|\. ?)$/;

const HOUSE_NUMBER_BEFORE =
  /(?<![\p{L}\d.,/:-])\d{1,5}[A-Za-z]?(?: \d{1,3}(?:st|nd|rd|th))?(?: [NSEW]\.?)? $/u;
const HOUSE_NUMBER_REACH = 22;
const STREET_ENDING = new RegExp(`(?:${STREET_ENDINGS.join("|")})$`, "iu");
const HOUSE_NUMBER_AFTER = /^ \d{1,4}[A-Za-z]?(?![\p{L}\d])/u;

export function localNamesIn({
  text,
  segmenter,
}: {
  text: string;
  /** Splits Chinese into words, which has no spaces. */
  segmenter: Intl.Segmenter;
}): LocalName[] {
  const tokens = nameTokensOf(text);
  const words = nameEvidenceIn({ text, tokens });
  const scores = words.map(({ token, evidence }) => {
    const score = scoreOf(evidence);
    const isTitled = token.cue === "title" || evidence.includes(`cue ${token.kind} title`);
    return isTitled ? { ...score, entity: "PERSON" as const } : score;
  });
  const whole = wholeNamesIn({ text, tokens });
  const found = foundWords({ text, words, scores });
  const nameEdges = new Set(whole.flatMap(({ start, end }) => [start, end]));
  const names = joinedNames({ text, words, found, scores, nameEdges }).map((name) =>
    name.entity === "LOCATION" ? withHouseNumber({ text, name }) : name,
  );
  const chinese = chineseNamesIn({ text, segmenter }).map((range) => ({
    ...range,
    entity: "PERSON" as const,
    isSure: true,
  }));
  const keyAt = jsonKeysOf(text);
  // One word names the thing in a "project_name", as with a Latin name; two or more are a person.
  const uncased = uncasedNamesIn(text);
  const alone = new Set(uncased.filter(({ start, end }) => !/\s/.test(text.slice(start, end))));
  const others = [...uncased, ...chinese]
    .toSorted((a, b) => a.start - b.start)
    .filter((name) => {
      const { start } = name;
      const place = keyAt(start);
      if (isKeyOrTool({ text, place, start, isSmall: false })) return false;
      const isThing = place.isThing && isInValueOf({ text, keyEnd: place.keyEnd, start });
      return !(isThing && alone.has(name));
    });
  const keyed = keyedNamesIn(text).map((range) => ({
    ...range,
    entity: "PERSON" as const,
    isSure: true,
  }));
  const isInKeyed = overlappingIn(keyed);
  const read = [...names, ...others, ...whole];
  const kept = read.filter((name) => isInKeyed(name).length === 0);
  return withoutOverlaps([...kept, ...keyed].toSorted((a, b) => a.start - b.start));
}

/** The names whose form gives them away, without those in a key or in code. */
function wholeNamesIn({
  text,
  tokens,
}: {
  text: string;
  tokens: readonly NameToken[];
}): LocalName[] {
  const keyAt = jsonKeysOf(text);
  const rows = fullNamesIn({
    tokens,
    isIntroduced: (at) => !isAfterThingName({ tokens, at }) && isIntroduced({ tokens, at }),
  });
  return rows.flatMap(({ first, last }) => {
    const { start = 0 } = tokens[first] ?? {};
    const { end = start } = tokens[last] ?? {};
    const isSmall = tokens[first]?.shape === "small";
    if (isKeyOrTool({ text, place: keyAt(start), start, isSmall })) return [];
    // The "j" of "j.k. rowan" is no name in code.
    const isInitial = tokens[first]?.word.length === 1;
    const ends = isInitial ? [last] : [first, last];
    if (ends.some((at) => isInCode({ text, tokens, at }))) return [];
    return [{ start, end, entity: "PERSON" as const, isSure: true }];
  });
}

/** What a "name" can be of, when it introduces no person: "file_name":"mark-laptop". */
const THINGS: ReadonlySet<string> = new Set(
  "file host server project repo repository app engine tool function package library framework".split(
    " ",
  ),
);

function isAfterThingName({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const [thing, name] = [tokens[at - 2], tokens[at - 1]];
  if (!thing || name?.lower !== "name" || !/^[ _-]$/.test(name.gap)) return false;
  return THINGS.has(thing.lower);
}

/** Whether a place is inside a JSON key, or in the value of one that names a model or a tool. */
function isKeyOrTool({
  text,
  place: { isKey, keyEnd, isIdentifier, isProduct },
  start,
  isSmall,
}: {
  text: string;
  place: JsonPlace;
  start: number;
  /** Whether the word is written as an identifier can be, without a capital. */
  isSmall: boolean;
}): boolean {
  if (isKey) return true;
  return (isProduct || (isSmall && isIdentifier)) && isInValueOf({ text, keyEnd, start });
}

/** Names in order, with two that share a character as one: the house number of two streets. */
export function withoutOverlaps(names: readonly LocalName[]): LocalName[] {
  const apart: LocalName[] = [];
  for (const name of names) {
    const last = apart.at(-1);
    if (last && name.start < last.end) {
      const end = Math.max(last.end, name.end);
      const entity = name.entity === "PERSON" ? name.entity : last.entity;
      apart[apart.length - 1] = { ...last, entity, end, isSure: last.isSure || name.isSure };
    } else apart.push(name);
  }
  return apart;
}

function scoreOf(evidence: readonly string[]): Score {
  let person = LEAN;
  let place = LEAN;
  for (const piece of evidence) {
    const weights = NAME_WEIGHTS.get(piece);
    if (!weights) continue;
    person += weights[0];
    place += weights[1];
  }
  return person >= place
    ? { entity: "PERSON", value: person }
    : { entity: "LOCATION", value: place };
}

/** The entity of each word that is hidden: by its own score, or by the name beside it. */
function foundWords({
  text,
  words,
  scores,
}: {
  text: string;
  words: readonly WordEvidence[];
  scores: readonly Score[];
}): (LocalName["entity"] | undefined)[] {
  const alone = foundAlone({ words, scores });
  return alone.map((entity, at) => {
    if (entity) return entity;
    const [left, right] = [alone[at - 1], alone[at + 1]];
    const [before, after] = [gapAfter({ text, words, at: at - 1 }), gapAfter({ text, words, at })];
    if (left && (before === "-" || isGivenNameAfterComma({ words, at, gap: before }))) return left;
    const beside = [BESIDE.test(before) && left, BESIDE.test(after) && right].filter((it) => !!it);
    // The "M" of "J. M. Brandt" is part of the name, whatever it scores.
    const isMiddleInitial = beside.length === 2 && words[at]?.token.shape === "initial";
    const isPossible = isMiddleInitial || (scores[at]?.value ?? 0) > BESIDE_A_NAME;
    return isPossible ? beside[0] : undefined;
  });
}

/** The entity of each word that its own score hides, or that is surely a name elsewhere. */
function foundAlone({
  words,
  scores,
}: {
  words: readonly WordEvidence[];
  scores: readonly Score[];
}): (LocalName["entity"] | undefined)[] {
  const sure = new Set(
    words.filter((_, at) => (scores[at]?.value ?? 0) > SURE).map(({ token }) => token.word),
  );
  return scores.map(({ entity, value }, at) => {
    const isNameElsewhere = value > BESIDE_A_NAME && sure.has(words[at]?.token.word ?? "");
    return value > 0 || isNameElsewhere ? entity : undefined;
  });
}

/** "SMITH, JOHN": a listed name in capitals after a found surname in capitals. */
function isGivenNameAfterComma({
  words,
  at,
  gap,
}: {
  words: readonly WordEvidence[];
  at: number;
  gap: string;
}): boolean {
  const [surname, given] = [words[at - 1]?.token, words[at]?.token];
  if (!surname || !given || !/^, ?$/.test(gap)) return false;
  return (
    [surname, given].every(({ shape }) => shape === "capitals") && "GSadg".includes(given.kind)
  );
}

/** "12 High Street" and "Hoofdstraat 12": the number of a house goes with its street. */
function withHouseNumber({ text, name }: { text: string; name: LocalName }): LocalName {
  const from = Math.max(0, name.start - HOUSE_NUMBER_REACH);
  const words = text.slice(name.start, name.end);
  const before = HOUSE_NUMBER_BEFORE.exec(text.slice(from, name.start));
  if (before) {
    // "7 names" is no address, "7 High Street" and "7 Hoofdstraat" are.
    const isAddress = / /.test(words) || STREET_ENDING.test(words);
    const start = name.start - before[0].length;
    return { ...name, start, isSure: name.isSure || isAddress };
  }
  if (!STREET_ENDING.test(words)) return name;
  const after = HOUSE_NUMBER_AFTER.exec(text.slice(name.end, name.end + 8));
  return after ? { ...name, end: name.end + after[0].length, isSure: true } : name;
}
