/**
 * The names and places of a whole text, found in this process with word lists and a table of
 * weights, no model and no service.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { overlappingIn } from "./covering-ranges.rules.ts";
import { fullNamesIn } from "./pii-full-names.rules.ts";
import { isInValueOf, isWholeValue } from "./pii-identifiers.rules.ts";
import { keyedNamesIn } from "./pii-keyed-names.rules.ts";
import { EVERYDAY, isInCode } from "./pii-name-code.rules.ts";
import { STREET_ENDINGS } from "./pii-name-cue-words.rules.ts";
import { COUNTRY_CODES, isPlaceKey } from "./pii-name-evidence-keys.rules.ts";
import {
  isBesideSmallWordInCapitals,
  isInPlaceName,
  isIntroduced,
  nameEvidenceIn,
  type WordEvidence,
} from "./pii-name-evidence.rules.ts";
import { gapAfter, joinedNames } from "./pii-name-joining.rules.ts";
import { type JsonPlace, jsonKeysOf } from "./pii-name-json-keys.rules.ts";
import type { TextRange } from "./pii-name-rule.rules.ts";
import { type NameToken, nameTokensOf } from "./pii-name-tokens.rules.ts";
import { NAME_WEIGHTS } from "./pii-name-weights.generated.ts";
import { isPlacePhrase } from "./pii-name-words.rules.ts";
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

/** The top group of first names by how many people bear them. */
const COMMON_NAME = 3;

/** The top group of places by how many people live there, of the word lists. */
const MOST_LIVED_IN = 3;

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
  const found = foundWords({ text, tokens, words, scores });
  const nameEdges = new Set(whole.flatMap(({ start, end }) => [start, end]));
  const keyAt = jsonKeysOf(text);
  const names = joinedNames({ text, words, found, scores, nameEdges }).map((name) =>
    name.entity === "LOCATION"
      ? withWholePlaceValue({ text, keyAt, name: withHouseNumber({ text, name }) })
      : name,
  );
  const chinese = chineseNamesIn({ text, segmenter }).map((range) => ({
    ...range,
    entity: "PERSON" as const,
    isSure: true,
  }));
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
    isLabelled: (at) => isAfterNameLabel({ tokens, at }),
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

function isAfterThingName({
  tokens,
  at,
  things = THINGS,
}: {
  tokens: readonly NameToken[];
  at: number;
  things?: ReadonlySet<string>;
}): boolean {
  const [thing, name] = [tokens[at - 2], tokens[at - 1]];
  if (!thing || name?.lower !== "name" || !/^[ _-]$/.test(name.gap)) return false;
  return things.has(thing.lower);
}

/** What a "name" can be of in a form label, where its value is no person's name. */
const THING_NAMES: ReadonlySet<string> = new Set(
  [
    ...THINGS,
    "product company organisation organization org business brand model class function test variable field column",
  ]
    .join(" ")
    .split(" "),
);

/** Whether a word is the value of a form label for a person, such as "NAME: JOHN DOE". */
function isAfterNameLabel({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const [label, gap] = [tokens[at - 1], tokens[at]?.gap ?? ""];
  if (!label || label.cue !== "named") return false;
  if (!/^[*_]*[ \t]{0,2}[:=][*_]*[ \t]{0,2}$/.test(gap)) return false;
  return !isAfterThingName({ tokens, at, things: THING_NAMES });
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
  tokens,
  words,
  scores,
}: {
  text: string;
  tokens: readonly NameToken[];
  words: readonly WordEvidence[];
  scores: readonly Score[];
}): (LocalName["entity"] | undefined)[] {
  const alone = foundAlone({ text, tokens, words, scores });
  const indexOf = new Map(tokens.map((token, at) => [token, at]));
  return alone.map((entity, at) => {
    if (entity) return entity;
    const [left, right] = [alone[at - 1], alone[at + 1]];
    const [before, after] = [gapAfter({ text, words, at: at - 1 }), gapAfter({ text, words, at })];
    if (left && (before === "-" || isGivenNameAfterComma({ words, at, gap: before }))) return left;
    const beside = [BESIDE.test(before) && left, BESIDE.test(after) && right].filter((it) => !!it);
    const place = indexOf.get(words[at]?.token as NameToken) ?? -1;
    if (beside.includes("LOCATION") && isInPlaceName({ tokens, at: place })) return "LOCATION";
    // The "M" of "J. M. Brandt" is part of the name, whatever it scores.
    const isMiddleInitial = beside.length === 2 && words[at]?.token.shape === "initial";
    const isPossible = isMiddleInitial || (scores[at]?.value ?? 0) > BESIDE_A_NAME;
    return isPossible ? beside[0] : undefined;
  });
}

/** The entity of each word that its own score hides, or that is surely a name elsewhere. */
function foundAlone({
  text,
  tokens,
  words,
  scores,
}: {
  text: string;
  tokens: readonly NameToken[];
  words: readonly WordEvidence[];
  scores: readonly Score[];
}): (LocalName["entity"] | undefined)[] {
  const indexOf = new Map(tokens.map((token, at) => [token, at]));
  const sure = new Set(
    words.filter((_, at) => (scores[at]?.value ?? 0) > SURE).map(({ token }) => token.word),
  );
  const keyAt = jsonKeysOf(text);
  return scores.map(({ entity, value }, at) => {
    const token = words[at]?.token;
    const isNameElsewhere = value > BESIDE_A_NAME && sure.has(token?.word ?? "");
    if (value > 0 || isNameElsewhere) return entity;
    if (token && isKeptBeside({ tokens, at: indexOf.get(token) ?? -1, value })) return entity;
    const isPlace = isBestKnownPlace(token) || isPlaceValue({ text, token, keyAt });
    return isPlace ? "LOCATION" : undefined;
  });
}

/** A listed name beside an ordinary word in capitals: "FOR SMITH", "TO JOHN". */
function isKeptBeside({
  tokens,
  at,
  value,
}: {
  tokens: readonly NameToken[];
  at: number;
  value: number;
}): boolean {
  const token = tokens[at];
  if (!token || !isListedName(token)) return false;
  const { given, surname, ordinary } = token.facts;
  const isOnlyName = (ordinary === 0 && given + surname > 0) || surname === COMMON_NAME;
  if (value <= BESIDE_A_NAME && !isOnlyName) return false;
  // A name that is a word too is no name after or before an article: "THE PRICE", "MARK THE BOX".
  const isWordToo = ordinary >= COMMON_WORD;
  if (isWordToo && tokens[at - 1]?.cue === "article") return false;
  return isBesideSmallWordInCapitals({ tokens, at, isArticleToo: !isWordToo });
}

const COMMON_WORD = 2;

/** A listed place or name, a country code, or a common name that is a word too: "ROSE", "HALL". */
function isListedName({ word, facts: { given, surname, place, ordinary } }: NameToken): boolean {
  const isCommon = given === COMMON_NAME || surname === COMMON_NAME;
  if (place > 0 || isCommon || COUNTRY_CODES.has(word)) return true;
  return given + surname > 0 && ordinary < EVERYDAY;
}

/** A listed place that is the whole value of a field for one: {"city":"Reading"}, "Sri Lanka". */
function isPlaceValue({
  text,
  token,
  keyAt,
}: {
  text: string;
  token: NameToken | undefined;
  keyAt: (start: number) => JsonPlace;
}): boolean {
  if (!token) return false;
  const { key, keyEnd } = keyAt(token.start);
  const field = fieldNameBefore({ text, keyEnd });
  if (!isPlaceKey({ key, name: field }) || !isInValueOf({ text, keyEnd, start: token.start }))
    return false;
  if (token.facts.place > 0 && isWholeValue({ text, start: token.start, end: token.end }))
    return true;
  return isPlacePhrase(quotedValueAround({ text, at: token.start }).toLowerCase());
}

/** The field name as written, "shippingCity" of {"shippingCity": ...}, before its colon. */
function fieldNameBefore({ text, keyEnd }: { text: string; keyEnd: number }): string {
  return /([^"\\]*)\\*"\s*:\s*$/.exec(text.slice(Math.max(0, keyEnd - 80), keyEnd))?.[1] ?? "";
}

/** The words between the quotes around a place: "Buenos Aires" of {"city":"Buenos Aires"}. */
function quotedValueAround({ text, at }: { text: string; at: number }): string {
  const { start, end } = quotesAround({ text, at });
  return text.slice(start, end).replace(/\s+/g, " ");
}

function quotesAround({ text, at }: { text: string; at: number }): { start: number; end: number } {
  const [open, close] = [text.lastIndexOf('"', at - 1), text.indexOf('"', at)];
  if (open < 0 || close < 0) return { start: at, end: at };
  return { start: open + 1, end: text[close - 1] === "\\" ? close - 1 : close };
}

/** The whole "Czech Republic" of {"country":"Czech Republic"} when one of its words is found. */
function withWholePlaceValue({
  text,
  keyAt,
  name,
}: {
  text: string;
  keyAt: (start: number) => JsonPlace;
  name: LocalName;
}): LocalName {
  const { key, keyEnd } = keyAt(name.start);
  const field = fieldNameBefore({ text, keyEnd });
  if (!isPlaceKey({ key, name: field }) || !isInValueOf({ text, keyEnd, start: name.start }))
    return name;
  const { start, end } = quotesAround({ text, at: name.start });
  if (start > name.start || end < name.end) return name;
  const words = quotedValueAround({ text, at: name.start }).toLowerCase();
  return isPlacePhrase(words) ? { ...name, start, end } : name;
}

/** The places most people live in, which no list holds as an everyday word: "Paris", "Tokyo". */
function isBestKnownPlace(token: NameToken | undefined): boolean {
  if (!token || token.cue !== "" || !["capitalised", "capitals"].includes(token.shape))
    return false;
  return token.facts.place === MOST_LIVED_IN && token.facts.ordinary < EVERYDAY;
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
