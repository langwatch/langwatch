/**
 * What speaks for and against each word of a text being a name or a place: the word, the words
 * beside it and where it stands. Each piece of evidence is a key of the weight table.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { isInIdentifier, isInValueOf, isWholeValue } from "./pii-identifiers.rules.ts";
import { EVERYDAY, isFullName, isInCode } from "./pii-name-code.rules.ts";
import {
  BE_WORDS,
  CONTRACTED_WORDS,
  type CueKind,
  SELF_WORDS,
  STREET_ENDINGS,
} from "./pii-name-cue-words.rules.ts";
import {
  type Cues,
  evidenceOf,
  isFieldLabel,
  NO_RUN,
  type Reading,
  COUNTRY_CODES,
  REGION_CODES,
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
    if (isOrdinaryInCapitals({ tokens, at }) && !isInLabelledName({ tokens, at })) return;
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

/** "TO DENVER", "FOR SMITH": a word beside an ordinary word in capitals that is no name itself. */
export function isBesideSmallWordInCapitals({
  tokens,
  at,
  isArticleToo = true,
}: {
  tokens: readonly NameToken[];
  at: number;
  isArticleToo?: boolean;
}): boolean {
  const [before, token, after] = [tokens[at - 1], tokens[at], tokens[at + 1]];
  const counts = (beside: NameToken) => isArticleToo || beside.cue !== "article";
  const isBefore = before !== undefined && token?.gap === " " && counts(before);
  const isAfter = after !== undefined && after.gap === " " && counts(after);
  return (
    (isBefore && isOrdinaryInCapitals({ tokens, at: at - 1 })) ||
    (isAfter && isOrdinaryInCapitals({ tokens, at: at + 1 }))
  );
}

/**
 * In capitals an ordinary word no list holds as a place, or a one-letter word, is no name: the "IN"
 * of "ANSWER IN JSON". Still read: a street word, a king's number ("Paul VI"), an acronym in a
 * sentence ("os EUA"), a state code that is no small word ("in CA") and an address.
 */
function isOrdinaryInCapitals({
  tokens,
  at,
}: {
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  const token = tokens[at];
  if (!token || !(isOrdinaryWord({ tokens, at }) || isSmallLetter({ tokens, at }))) return false;
  if (isReadInCapitals({ tokens, at })) return false;
  return !REGION_CODES.has(token.word) || isSmallWordNotState({ tokens, at });
}

const LONGEST_LABELLED_NAME = 6;
const LABEL_GAP = /^\s*[:=]\s*$/;

/** Small words inside a surname, as in "van der Berg" and "de la Cruz": no boundary. */
const NAME_PARTICLES: ReadonlySet<string> = new Set(
  (
    "van von der den het de del della dello di da do dos das du des la las los le lo zu zur zum " +
    "ter ten te t bin ibn el al"
  ).split(" "),
);

/** Cues of a word that stands beside a name and is none, so the name ends before it. */
const BOUNDARY_CUES: ReadonlySet<CueKind> = new Set([
  "title",
  "greeting",
  "named",
  "speech",
  "place",
  "article",
  "calendar",
  "term",
  "company",
]);

/**
 * A word that ends the name after a label: the "IS" of "NAME: JOHN IS INVALID" and the "IN" of
 * "NAME: JOHN IN THE FIELD" are grammar, not part of the name, and no ordinary word after them
 * is read as the name either. A word some list holds as a name is no boundary: the "SON" of
 * "NAME: JOHN SON" is a surname, though "son" is a form of "to be" elsewhere.
 */
function isNameBoundary(token: NameToken): boolean {
  if (token.kind !== "o" || NAME_PARTICLES.has(token.lower)) return false;
  return BE.test(token.lower) || BOUNDARY_CUES.has(token.cue);
}

/**
 * A word of the name after a form label, "NAME: JOHN DOE": the label says a name follows, so a
 * surname that is also an ordinary word or an abbreviation is read there, though capitals alone
 * would keep it. The walk back is bounded, so long texts stay as fast. A word the next label
 * follows ("... DOE ADDRESS: ...") is that label, not part of the name.
 */
function isInLabelledName({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const token = tokens[at];
  if (!token || token.shape !== "capitals") return false;
  if (LABEL_GAP.test(tokens[at + 1]?.gap ?? "")) return false;
  let first = at;
  while (
    first > 0 &&
    at - first < LONGEST_LABELLED_NAME &&
    tokens[first]?.gap === " " &&
    tokens[first - 1]?.shape === "capitals"
  ) {
    first -= 1;
  }
  const label = tokens[first - 1];
  if (!label || label.cue !== "named" || !LABEL_GAP.test(tokens[first]?.gap ?? "")) return false;
  if (tokens.slice(first, at + 1).some(isNameBoundary)) return false;
  return tokens.slice(first, at).some(({ kind }) => "GSg".includes(kind)) || first === at;
}

/** A word in capitals that is still read: beside a name, in an address or a place, a number. */
function isReadInCapitals({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const [before, token, next] = [tokens[at - 1], tokens[at], tokens[at + 1]];
  if (!token) return false;
  const isNameLike = token.cue === "" && token.facts.ordinary < EVERYDAY;
  if (isNameLike && isBesideName({ before, token, next })) return true;
  const isBeforeStreet = next?.cue === "street" && next.shape !== "small";
  const isStreet = token.cue === "street" || (isBeforeStreet && !BESIDE_A_NAME_CUES.has(token.cue));
  // The town after a street: "12 HIGH STREET, BATH".
  if (before?.cue === "street" && /^, ?$/.test(token.gap)) return true;
  if (isStreet || isInAddress({ tokens, at }) || isNumberOfName({ tokens, at })) return true;
  return isInPlaceName({ tokens, at });
}

/** The "IN" of "ANSWER, IN ENGLISH", not of "Carmel, IN 46032"; the "CA" of "in CA" is a state. */
function isSmallWordNotState({
  tokens,
  at,
}: {
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  const [before, token, next] = [tokens[at - 1], tokens[at], tokens[at + 1]];
  if (!token) return false;
  const isSmallWord = token.facts.ordinary === EVERYDAY && !COUNTRY_CODES.has(token.word);
  if (token.cue === "" && !isSmallWord) return false;
  const isPlace = (beside?: NameToken) => (beside?.facts.place ?? 0) > 0 || isCountry(beside);
  const isPostcode = /^\d{5}$/.test(next?.word ?? "");
  const isAfterComma = /^, ?$/.test(token.gap);
  // "Effingham, IL, near": a town written with a capital, then the state between commas.
  const isAfterTown =
    isAfterComma && before?.shape === "capitalised" && (next?.gap ?? ",")[0] === ",";
  if (isPostcode || isAfterTown || (isAfterComma && isPlace(before))) return false;
  // "Dr, VA, USA" and "in CA" are states; IN, a cue word, is one only after a comma as above.
  return token.cue !== "" || !(isPlace(before) || isPlace(next));
}

function isCountry(token?: NameToken): boolean {
  return COUNTRY_CODES.has(token?.word ?? "");
}

const LONGEST_STREET_NAME = 3;
const STREET_ENDING = new RegExp(`(?:${STREET_ENDINGS.join("|")})$`, "iu");

/** "9 STATION ROAD", "18 THE CRESCENT", the "TO" of "TO KERKSTRAAT 12": part of an address. */
function isInAddress({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const [next, after] = [tokens[at + 1], tokens[at + 2]];
  if (next && STREET_ENDING.test(next.word) && after?.shape === "number") return true;
  const nearby = (from: number, to: number) => tokens.slice(Math.max(0, from), to);
  const isAfterNumber = nearby(at - LONGEST_STREET_NAME, at).some(
    ({ shape }) => shape === "number",
  );
  return (
    isAfterNumber && nearby(at, at + LONGEST_STREET_NAME + 1).some(({ cue }) => cue === "street")
  );
}

/** The "SATO" of "MARY SATO" and the "LY" of "MR LY": a word with no cue beside a name. */
function isBesideName({
  before,
  token,
  next,
}: {
  before: NameToken | undefined;
  token: NameToken;
  next: NameToken | undefined;
}): boolean {
  const isName = (beside: NameToken | undefined) => "GSg".includes(beside?.kind || "-");
  const isAfter = token.gap === " " && (isName(before) || before?.cue === "title");
  return isAfter || (next?.gap === " " && isName(next));
}

function isOrdinaryWord({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const token = tokens[at];
  if (token?.shape !== "capitals" || token.kind !== "o") return false;
  if (token.facts.place > 0 || token.facts.ordinary === 0) return false;
  return BESIDE_A_NAME_CUES.has(token.cue) || isBesideCapitals({ tokens, at });
}

/** Words that stand beside a name and are none: "TO", "FROM", "THE", "WITH". */
const BESIDE_A_NAME_CUES: ReadonlySet<string> = new Set(["place", "article", "speech"]);

function isBesideCapitals({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  return [tokens[at - 1], tokens[at + 1]].some((beside) => beside?.shape === "capitals");
}

/** The "A" of "TO A HUMAN" and the "Y" of "PAN Y VINO", not the "A" of "JOHN A SMITH". */
function isSmallLetter({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const token = tokens[at];
  if (
    token?.shape !== "initial" ||
    token.cue === "" ||
    (tokens[at + 1]?.gap ?? "").startsWith(".")
  ) {
    return false;
  }
  const isAfterName = ["G", "S"].includes(tokens[at - 1]?.kind ?? "");
  return !isAfterName && isBesideCapitals({ tokens, at });
}

const LONGEST_PLACE_NAME = 4;

/** The "NEW" of "NEW JERSEY" and the "LAS" of "LAS VEGAS": a word of a listed place of several. */
export function isInPlaceName({
  tokens,
  at,
}: {
  tokens: readonly NameToken[];
  at: number;
}): boolean {
  for (let first = Math.max(0, at - LONGEST_PLACE_NAME + 1); first <= at; first += 1) {
    if (!startsPlacePhrase(tokens[first]?.lower ?? "")) continue;
    let words = tokens[first]?.lower ?? "";
    for (let last = first + 1; last < first + LONGEST_PLACE_NAME; last += 1) {
      const token = tokens[last];
      if (!token || !/^[ -]$/.test(token.gap)) break;
      words += ` ${token.lower}`;
      if (last >= at && isPlacePhrase(words)) return true;
    }
  }
  return false;
}

const ROMAN_NUMBER = /^[IVXL]+$/;

/** "Benedict XVI", "Ramses II": a king's or a pope's number goes with his name. */
function isNumberOfName({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const [before, token] = [tokens[at - 1], tokens[at]];
  if (!before || !token || !ROMAN_NUMBER.test(token.word) || token.gap !== " ") return false;
  return before.shape === "capitalised" || before.shape === "capitals";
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
    while (
      isInRun({
        token: tokens[end],
        isFirst: end === first,
        isLabel: isFieldLabel({ tokens, at: end }),
      })
    )
      end += 1;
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

function isInRun({
  token,
  isFirst,
  isLabel,
}: {
  token: NameToken | undefined;
  isFirst: boolean;
  isLabel: boolean;
}): boolean {
  if (!token || ["small", "uncased", "number", "inner-capital"].includes(token.shape)) return false;
  // The next field's label starts its own row: "NAME: JOHN DOE AGE: 42".
  if (isLabel && !isFirst) return false;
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
