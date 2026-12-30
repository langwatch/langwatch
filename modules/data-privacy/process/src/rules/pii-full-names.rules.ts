/**
 * Whole names that their form gives away, whatever each word scores on its own: initials and a
 * surname, a first name and a surname, one with small words between, a title before a surname.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { EVERYDAY } from "./pii-name-code.rules.ts";
import type { NameToken } from "./pii-name-tokens.rules.ts";

/** The first and the last word of a name. */
type NameRow = Readonly<{ first: number; last: number }>;

/** Small words inside a surname: "van der Berg", "de la Cruz", "'t Hof". */
const PARTICLES: ReadonlySet<string> = new Set(
  (
    "van von der den het de del della dello di da do dos das du des la las los le lo zu zur zum " +
    "ter ten te t bin ibn el al"
  ).split(" "),
);

/** Those that also stand before any noun, so alone they open no surname. */
const ARTICLES: ReadonlySet<string> = new Set(
  "der den het des la las los le lo zum t el al te".split(" "),
);

/** Those before which a surname needs no list: "van Quimplet", "zu Xanten". */
const ONLY_IN_SURNAMES: ReadonlySet<string> = new Set("van von zu ter ten bin ibn".split(" "));

const MOST_PARTICLES = 3;
const MOST_WORDS = 6;

const AFTER_INITIAL = /^\. ?-?$/;
const BEFORE_SMALL = /^(?: | ?['’])$/;
const ELIDED_SURNAME = /^(?:[dloDLO]|[Dd]ell|[Dd]all)['’]\p{Lu}\p{L}{2}/u;
const ELIDED_SMALL = /^(?:[dol]|dell|dall)['’]\p{L}{3}/u;

/** What a listed name can be as well and is then no surname: a month, a product, a company. */
const OTHER_THINGS: ReadonlySet<string> = new Set(["calendar", "term", "company"]);

const TELUGU = /^\p{Script=Telugu}/u;

/** Every name in the words of a text that its form gives away, in order. */
export function fullNamesIn({
  tokens,
  isIntroduced,
  isLabelled = () => false,
}: {
  tokens: readonly NameToken[];
  /** Whether the words before one say that a name follows: "my name is". */
  isIntroduced: (at: number) => boolean;
  /** Whether a form label right before one says it is a person's name: "NAME:". */
  isLabelled?: (at: number) => boolean;
}): NameRow[] {
  const rows: NameRow[] = [];
  for (let at = 0; at < tokens.length; at += 1) {
    const row = rowAt({ tokens, at, isIntroduced, isLabelled });
    if (row.last < row.first) continue;
    rows.push(row);
    at = row.last;
  }
  return rows;
}

/** The name that starts at a word; its last word is -1 where there is none. */
function rowAt({
  tokens,
  at,
  isIntroduced,
  isLabelled,
}: {
  tokens: readonly NameToken[];
  at: number;
  isIntroduced: (at: number) => boolean;
  isLabelled: (at: number) => boolean;
}): NameRow {
  const token = tokens[at];
  if (!token) return { first: at, last: -1 };
  if (token.cue === "title" && (token.shape !== "small" || token.lower.length > 3)) {
    return titledRow({ tokens, at });
  }
  const turned = turnedRow({ tokens, at });
  if (turned.last >= at) return turned;
  if (token.shape === "small") {
    const canStart = !PARTICLES.has(token.lower) && isIntroduced(at);
    return canStart ? smallRow({ tokens, at }) : turned;
  }
  if (token.shape === "uncased") return uncasedRow({ tokens, at });
  if (token.shape === "initial") {
    return initialsRow({ tokens, at, isLabelled: isLabelled(at) });
  }
  const isGiven = token.facts.given >= 2 && !PARTICLES.has(token.lower);
  return isCapital(token) && isGiven
    ? givenRow({ tokens, at, isLabelled: isLabelled(at) })
    : turned;
}

/** "Dr. de la Cruz", "signor Conti": the name after a title. */
function titledRow({ tokens, at }: { tokens: readonly NameToken[]; at: number }): NameRow {
  const none = { first: at, last: -1 };
  // The "ra" of "Sig.ra Rossi" and the "ssa" of "Dott.ssa Rossi" belong to the title.
  const ending = tokens[at + 1];
  const isLongTitle = ending?.gap === "." && ending.shape === "small" && ending.word.length <= 3;
  const first = isLongTitle ? at + 2 : at + 1;
  const next = tokens[first];
  if (!next || !/^\.? $/.test(next.gap)) return none;
  const last = surnameFrom({ tokens, at: first, isBareToo: isShortTitle({ tokens, at }) });
  // "director de Santa Maria" is one of a place.
  const isOfPlace =
    tokens[at]?.shape === "small" && last === first + 1 && next.lower.startsWith("d");
  return last < 0 || isOfPlace ? none : { first, last };
}

/** "van der Meer, Ludwig" and "Rossi, Marco": the surname first, then a comma. */
function turnedRow({ tokens, at }: { tokens: readonly NameToken[]; at: number }): NameRow {
  const none = { first: at, last: -1 };
  const token = tokens[at];
  const isAlone = !token || at === 0 || /["“”[({;:|\n]/.test(token.gap);
  const opened = surnameEnd({ tokens, at, isUnlistedToo: isAlone });
  const last = opened < 0 && token && isListedSurname(token) ? at : opened;
  const [surname, given] = [tokens[last], tokens[last + 1]];
  if (!surname || !given || !/^, ?$/.test(given.gap)) return none;
  if (!isCapital(given) || given.facts.given < 2 || isPlaceOfTwo({ left: surname, right: given })) {
    return none;
  }
  return { first: at, last: last + 1 };
}

/** Two words of a script without capitals: a surname after a first name or an unlisted word. */
function uncasedRow({ tokens, at }: { tokens: readonly NameToken[]; at: number }): NameRow {
  const none = { first: at, last: -1 };
  const [first, surname] = [tokens[at], tokens[at + 1]];
  if (!first || surname?.shape !== "uncased" || surname.gap !== " ") return none;
  if (surname.facts.surname < 2 || surname.facts.ordinary >= EVERYDAY) return none;
  const { given, ordinary } = first.facts;
  // Few Telugu first names are listed, so there a listed surname is enough.
  const isUnlisted = TELUGU.test(first.word) && isUnknown(first) && surname.facts.ordinary === 0;
  const isName = (given >= 2 && ordinary < EVERYDAY) || isUnlisted;
  return isName ? { first: at, last: at + 1 } : none;
}

/** "J. Smith", "R. J. Cooper", "J.-P. Martin", "J. de Vries". */
function initialsRow({
  tokens,
  at,
  isLabelled = false,
}: {
  tokens: readonly NameToken[];
  at: number;
  isLabelled?: boolean;
}): NameRow {
  let next = at + 1;
  while (next - at < MOST_WORDS && isInitialAfter(tokens[next])) next += 1;
  const isAfterInitial = /^\. ?$/.test(tokens[next]?.gap ?? "");
  const isCode = isRegionCode({ tokens, at, next });
  const isLettered = next - at > 1 || !isListLetter({ tokens, at });
  const isBareToo = isOwnWord({ tokens, at }) && isLettered && !isCode;
  const last = surnameFrom({ tokens, at: next, isBareToo, isLabelled });
  return { first: at, last: isAfterInitial ? last : -1 };
}

const LONGEST_CODE = 3;

/** "U. S.", "U. K.": initials that spell a code, from any letter of them. */
function isRegionCode({
  tokens,
  at,
  next,
}: {
  tokens: readonly NameToken[];
  at: number;
  next: number;
}): boolean {
  let first = at;
  const earliest = Math.max(0, at - LONGEST_CODE + 1);
  while (
    first > earliest &&
    isInitialAfter(tokens[first]) &&
    tokens[first - 1]?.shape === "initial"
  ) {
    first -= 1;
  }
  const letters = tokens.slice(first, next).map(({ word }) => word.toUpperCase());
  return DOTTED_CODES.has(letters.join(""));
}

/** Codes written with full stops; most state codes ("M. A.", "D. E.") are a person's initials. */
const DOTTED_CODES: ReadonlySet<string> = new Set(["US", "USA", "UK", "EU", "DC"]);

/** The "B" of "6389B." ends a number and opens no name. */
function isOwnWord({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  return at === 0 || (tokens[at]?.gap ?? "") !== "";
}

/** Words before a letter that numbers a part, not a person: "Option A.", "Choose A.". */
const LETTERED: ReadonlySet<string> = new Set(
  "option section appendix annex step part chapter question answer item exhibit schedule figure table plan type class grade group level tier vitamin choose select pick press".split(
    " ",
  ),
);

/** "A. Photosynthesis" on its own line, "Option A." and "A. Terraform B. Ansible". */
function isListLetter({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const gap = tokens[at]?.gap ?? "";
  const lineStart = gap.lastIndexOf("\n");
  if (at === 0 || (lineStart >= 0 && /^[\s*>-]*$/.test(gap.slice(lineStart + 1)))) return true;
  if (isLetterInRow({ tokens, at })) return true;
  return LETTERED.has(tokens[at - 1]?.lower ?? "");
}

/** "A. Terraform B. Ansible": a letter next to the one before or after it in the alphabet. */
function isLetterInRow({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const code = tokens[at]?.word.charCodeAt(0) ?? 0;
  const isLetter = (token: NameToken | undefined, step: number) =>
    token?.shape === "initial" && token.word.charCodeAt(0) === code + step;
  const isOpening = (place: number) => (tokens[place + 1]?.gap ?? "").startsWith(".");
  // "A. Hollister, B. Quimby" are two people: a comma before the next letter ends the row.
  const isListed = (later: number) => !(tokens[later]?.gap ?? "").includes(",");
  const [before, after] = [at - 2, at + 2];
  return (
    (isLetter(tokens[before], -1) && isOpening(before) && isListed(at)) ||
    (isLetter(tokens[after], 1) && isOpening(after) && isListed(after))
  );
}

/** The "J." of "R. J. Cooper". */
function isInitialAfter(token: NameToken | undefined): boolean {
  return token?.shape === "initial" && AFTER_INITIAL.test(token.gap);
}

/** "Marco Bianchi", "Gian-Luca Riva", "Jan van der Berg", "John F. Miller". */
function givenRow({
  tokens,
  at,
  isLabelled = false,
}: {
  tokens: readonly NameToken[];
  at: number;
  isLabelled?: boolean;
}): NameRow {
  const none = { first: at, last: -1 };
  let given = at;
  while (given - at < MOST_WORDS && isMiddle({ before: tokens[given], token: tokens[given + 1] })) {
    given += 1;
  }
  // The last first name may be the surname itself: "Pablo Martin".
  for (let before = given; before >= at; before -= 1) {
    const last = surnameAfter({ tokens, at: before, isLabelled });
    const left = tokens[before];
    if (!left || last < 0) continue;
    return isPlaceOfTwo({ left, right: tokens[last] }) ? none : { first: at, last };
  }
  return none;
}

/** The end of the surname right after a first name or its initial; -1 for none. */
function surnameAfter({
  tokens,
  at,
  isLabelled = false,
}: {
  tokens: readonly NameToken[];
  at: number;
  isLabelled?: boolean;
}): number {
  const [left, right] = [tokens[at], tokens[at + 1]];
  if (!left || !right) return -1;
  const beside = left.shape === "initial" ? /^\. ?$/ : /^[ -]$/;
  if (!beside.test(right.gap)) return -1;
  const isOnlyName = left.facts.ordinary < EVERYDAY && left.facts.place < 2;
  return surnameFrom({ tokens, at: at + 1, isUnlistedToo: isOnlyName, isLabelled });
}

/** A second first name or an initial after the first: "Anna Maria", "John F.". */
function isMiddle({
  before,
  token,
}: {
  before: NameToken | undefined;
  token: NameToken | undefined;
}): boolean {
  if (!token) return false;
  const isBeside = /^[ -]$/.test(token.gap);
  if (!isBeside && !(before?.shape === "initial" && AFTER_INITIAL.test(token.gap))) return false;
  return token.shape === "initial" || (isCapital(token) && token.facts.given >= 2);
}

function isListedSurname(token: NameToken): boolean {
  const { surname, ordinary } = token.facts;
  if (OTHER_THINGS.has(token.cue) || !isCapital(token)) return false;
  return surname >= 2 && ordinary < EVERYDAY;
}

/** "Santiago de Compostela", "Victoria Durango": two words that are places too. */
function isPlaceOfTwo({ left, right }: { left: NameToken; right: NameToken | undefined }): boolean {
  return left.facts.place >= 2 && (right?.facts.place ?? 0) > 0;
}

/** The end of a surname, listed or opened by small words; -1 for none. */
function surnameFrom({
  isBareToo = false,
  isLabelled = false,
  ...place
}: {
  tokens: readonly NameToken[];
  at: number;
  isUnlistedToo?: boolean;
  /** After initials or a short title, where any word no list holds as ordinary is a surname. */
  isBareToo?: boolean;
  /** After a label for a person's name, where any capitalised word can be the surname. */
  isLabelled?: boolean;
}): number {
  const first = place.tokens[place.at];
  if (first && isListedSurname(first)) return longerEnd({ tokens: place.tokens, last: place.at });
  const end = surnameEnd({ ...place, isLabelled });
  if (end >= 0 || !(isBareToo || isLabelled) || !first) return end;
  if (!isUnlistedSurname(first, isLabelled)) return end;
  return longerEnd({ tokens: place.tokens, last: place.at });
}

/**
 * After initials, a title or a name label, a capitalised word no list holds as ordinary:
 * "J. R. Hollister".
 */
function isUnlistedSurname(token: NameToken, isLabelled = false): boolean {
  if (!isCapital(token)) return false;
  if (isLabelled) return true;
  if (token.cue !== "" || /['’]/.test(token.word)) return false;
  return token.facts.ordinary === 0;
}

const LONGEST_SHORT_TITLE = 3;

/** "Mr. Hollister", "Dr Hollister", "MR. HOLLISTER": a short title, not "Car Rental". */
function isShortTitle({ tokens, at }: { tokens: readonly NameToken[]; at: number }): boolean {
  const title = tokens[at];
  const isStop = (tokens[at + 1]?.gap ?? "").startsWith(".");
  if (title?.shape === "capitals" || title?.shape === "initial") return isStop;
  if (title?.shape !== "capitalised") return false;
  return isStop || (title.word.length <= LONGEST_SHORT_TITLE && title.facts.ordinary < EVERYDAY);
}

/** The end of a surname that opens with small words, with a second one after it; -1 for none. */
function surnameEnd(place: {
  tokens: readonly NameToken[];
  at: number;
  isUnlistedToo?: boolean;
  isLabelled?: boolean;
}): number {
  const last = openedEnd(place);
  return last < 0 ? last : longerEnd({ tokens: place.tokens, last });
}

/** The last word of one surname that opens with small words, "de la Cruz"; -1 for none. */
function openedEnd({
  tokens,
  at,
  isUnlistedToo = false,
  isLabelled = false,
}: {
  tokens: readonly NameToken[];
  at: number;
  /** Whether what stands before is surely a first name, so any capital word can be a surname. */
  isUnlistedToo?: boolean;
  /** Whether a label for a person's name stands before, so any capital word can be a surname. */
  isLabelled?: boolean;
}): number {
  const first = tokens[at];
  if (isElided(first)) return at;
  let next = at;
  while (next - at < MOST_PARTICLES && isParticle({ token: tokens[next], isFirst: next === at })) {
    next += 1;
  }
  const surname = tokens[next];
  const count = next - at;
  if (count === 0 || !surname || !isCapital(surname) || !BEFORE_SMALL.test(surname.gap)) return -1;
  const particles = tokens.slice(at, next).map(({ lower }) => lower);
  const isOnlyInSurnames = particles.some((word) => ONLY_IN_SURNAMES.has(word));
  if (count === 1) {
    if (ARTICLES.has(first?.lower ?? "") && first?.shape === "small") return -1;
    if (
      !canBeSurname({
        surname,
        isOnlyInSurnames: isOnlyInSurnames || isUnlistedToo || isLabelled,
      })
    ) {
      return -1;
    }
  } else if (
    !isOnlyInSurnames &&
    !canBeSurname({ surname, isOnlyInSurnames: isOnlyInSurnames || isLabelled })
  ) {
    return -1;
  }
  return next;
}

/** Goes on over a second surname: "García Márquez", "del Carmen Ortiz", "Müller-Lüdenscheidt". */
function longerEnd({ tokens, last }: { tokens: readonly NameToken[]; last: number }): number {
  let end = last;
  for (let next = tokens[end + 1]; next && end - last < MOST_WORDS; next = tokens[end + 1]) {
    // "Bakker-de Vries".
    const opened = next.gap === "-" ? openedEnd({ tokens, at: end + 1 }) : -1;
    if (opened >= 0) {
      end = opened;
      continue;
    }
    const isJoined = next.gap === "-" && isCapital(next);
    const isSecond = next.gap === " " && isListedSurname(next);
    if (!isJoined && !isSecond) break;
    end += 1;
  }
  return end;
}

/** "my name is paolo d'amico and", "je m'appelle j. dupont": the name of who says so. */
function smallRow({ tokens, at }: { tokens: readonly NameToken[]; at: number }): NameRow {
  let first = at;
  while (tokens[first]?.lower.length === 1 && AFTER_INITIAL.test(tokens[first + 1]?.gap ?? "")) {
    first += 1;
  }
  const token = tokens[first];
  if (!token || /[,-]/.test(tokens[at]?.gap ?? "")) return { first: at, last: -1 };
  const last = smallRowEnd({ tokens, at: first });
  const { given, surname, ordinary } = token.facts;
  const isListed = given >= 2 || surname >= 2;
  // "will" and "hans" are ordinary words too: a surname after one says it is a name.
  const isOpened = tokens.slice(first, last).some(({ lower }) => ONLY_IN_SURNAMES.has(lower));
  const isSurname = isOpened || (last > first && (tokens[last]?.facts.surname ?? 0) >= 2);
  const isNamed = given >= 2 && isSurname;
  const isName = ordinary < EVERYDAY ? isListed || first > at : isNamed;
  return { first: at, last: isName ? last : -1 };
}

/** The last word that can go on with a name in small letters. */
function smallRowEnd({ tokens, at }: { tokens: readonly NameToken[]; at: number }): number {
  let end = at;
  for (let next = at + 1; next <= at + MOST_WORDS; next += 1) {
    const token = tokens[next];
    if (token?.shape !== "small" || !/^(?: |-| ['’])$/.test(token.gap)) break;
    if (PARTICLES.has(token.lower)) continue;
    const isOpened = next - 1 > end;
    const { surname, given, ordinary } = token.facts;
    const isListed = ordinary < EVERYDAY && (surname > 0 || given > 0);
    if (!isListed && !isUnknown(token) && !isOpened && !ELIDED_SMALL.test(token.word)) break;
    end = next;
  }
  return end;
}

function isParticle({
  token,
  isFirst = false,
}: {
  token: NameToken | undefined;
  /** Then what stands before it is no part of the name. */
  isFirst?: boolean;
}): boolean {
  if (!token || !PARTICLES.has(token.lower)) return false;
  return isFirst || BEFORE_SMALL.test(token.gap);
}

/** "Jeanne d'Arcy". */
function isElided(token: NameToken | undefined): boolean {
  return token !== undefined && ELIDED_SURNAME.test(token.word);
}

/** A word that no list holds and that is no cue. */
function isUnknown({ cue, facts }: NameToken): boolean {
  const { given, surname, place, ordinary, capital } = facts;
  return cue === "" && given + surname + place + ordinary + capital === 0;
}

function isCapital({ shape }: NameToken): boolean {
  return shape === "capitalised" || shape === "capitals";
}

/** After a small word: a listed name or place, or after "van" a word no list knows, not a noun. */
function canBeSurname({
  surname: { facts },
  isOnlyInSurnames,
}: {
  surname: NameToken;
  isOnlyInSurnames: boolean;
}): boolean {
  const { surname, place, ordinary, capital, given } = facts;
  if (surname >= 2) return true;
  if (ordinary >= EVERYDAY) return false;
  return surname + place + given > 0 || (isOnlyInSurnames && ordinary + capital === 0);
}
