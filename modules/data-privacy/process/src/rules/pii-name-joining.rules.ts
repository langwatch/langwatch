/**
 * Joins the found words of a text into names: "Juan" and "Cruz" of "Juan de la Cruz" are one.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import type { LocalName, Score } from "./pii-local-names.rules.ts";
import { isNamePair } from "./pii-name-code.rules.ts";
import { HYPHENATED_JOINING_WORDS, JOINING_WORDS } from "./pii-name-cue-words.rules.ts";
import type { WordEvidence } from "./pii-name-evidence.rules.ts";
import { isSentenceEnd } from "./pii-name-tokens.rules.ts";

/** What joins two found words into one name: "van der", "aan den", an initial's dot. */
const JOINS = new RegExp(
  `^(?: |-|\\. ?|['’]| - | (?:${JOINING_WORDS.join("|")}) |-(?:${HYPHENATED_JOINING_WORDS.join("|")})-)$`,
);

/** Of those, what stands between a person and where they are: "Julia Brandt in Rotterdam". */
const BETWEEN_TWO =
  /^ (?:in|on|upon|of|of the|a|am|an der|op|op den|aan de|aan den|sur|sous|en|y|e|i) $/;

/** A small word that joins two parts of a surname: "Juan de la Cruz". */
const PARTICLE_GAP = /^ \p{L}/u;

/** How ordinary a word is from which a list that holds it is not enough: "Nice", "Will". */
const EVERYDAY = 2;

/** The score that is enough for a word no list knows; German writes every noun with a capital. */
const SURE_ALONE: Readonly<Record<LocalName["entity"], number>> = { PERSON: 2, LOCATION: 3 };

/** Evidence that says a word is a name or a place, whatever the lists know of it. */
const SAYS_SO: Readonly<Record<LocalName["entity"], RegExp>> = {
  PERSON: /^(?:(?:run )?cue \S+ (?:named|title|greeting)|key person .*)$/,
  LOCATION: /^(?:phrase [12]|region true|street next |key place )/,
};

/** What stands between a word and the next; a line break where there is no next one. */
export function gapAfter({
  text,
  words,
  at,
}: {
  text: string;
  words: readonly WordEvidence[];
  at: number;
}): string {
  const [first, second] = [words[at]?.token, words[at + 1]?.token];
  if (!first || !second) return "\n";
  const gap = text.slice(first.end, second.start);
  return isSentenceEnd({ before: first, first: words[at - 1]?.token, gap }) ? "\n" : gap;
}

/** A listed name that is no everyday word, one a cue or a JSON key names, or a high score. */
function isSureOf({
  word: { token, evidence },
  entity,
  score,
}: {
  word: WordEvidence;
  entity: LocalName["entity"];
  score: number;
}): boolean {
  if (evidence.some((piece) => SAYS_SO[entity].test(piece))) return true;
  const { given, surname, place, ordinary } = token.facts;
  if (token.cue === "term" || token.cue === "calendar") return false;
  if (entity === "LOCATION" && place >= Math.max(ordinary, EVERYDAY)) return true;
  if (ordinary >= EVERYDAY) return false;
  return given + surname + place > 0 || (token.word.length > 1 && score > SURE_ALONE[entity]);
}

/** A word joined to the one before: whether the two are a full name, and surely a person's. */
type Pair = Readonly<{ isFullName: boolean; isPerson: boolean }>;

/**
 * "Mark Young" is a full name: a common first name beside a common surname. As both are everyday
 * words and no places, it is a person, unless a number before makes it a street.
 */
function pairOf({ left, right }: { left: WordEvidence | undefined; right: WordEvidence }): Pair {
  if (!left || !isNamePair({ left: left.token, right: right.token })) {
    return { isFullName: false, isPerson: false };
  }
  const isPerson =
    [left, right].every(({ token: { facts } }) => facts.ordinary >= EVERYDAY && !facts.place) &&
    !left.evidence.some((piece) => piece.startsWith("number before"));
  return { isFullName: true, isPerson };
}

export function joinedNames({
  text,
  words,
  found,
  scores,
  nameEdges,
}: {
  text: string;
  words: readonly WordEvidence[];
  found: readonly (LocalName["entity"] | undefined)[];
  scores: readonly Score[];
  /** Where the names start and end whose form gives them away. */
  nameEdges: ReadonlySet<number>;
}): LocalName[] {
  const names: LocalName[] = [];
  let surest = 0;
  let lastAt = -1;
  for (const [at, word] of words.entries()) {
    const entity = found[at];
    if (!entity) continue;
    const { start, end } = word.token;
    const score = scores[at]?.value ?? 0;
    const say = sayOf({ word, score });
    const last = names.at(-1);
    const left = lastAt === at - 1 ? words[at - 1] : undefined;
    const gap = left ? gapAfter({ text, words, at: at - 1 }) : text.slice(last?.end, start);
    // The "Berg" of "Jan van der Berg in Rotterdam" ends a name, whatever kind it was found as.
    const isSameKind = last?.entity === entity && !nameEdges.has(last.end) && !nameEdges.has(start);
    const isJoined = isOneName({ gap, isBeside: !!left, isSameKind });
    const pair = pairOf({ left: isJoined ? left : undefined, right: word });
    const name = {
      entity,
      start,
      end,
      isSure: pair.isFullName || isSureOf({ word, entity, score }),
    };
    const joining = isJoined ? { isPerson: pair.isPerson, gap, isSurer: say > surest } : undefined;
    addName({ names, name, joining });
    surest = Math.max(isJoined ? surest : 0, say);
    lastAt = at;
  }
  return names;
}

/** Adds a word as a name of its own, or as one more word of the last name. */
function addName({
  names,
  name,
  joining,
}: {
  names: LocalName[];
  name: LocalName;
  joining: Readonly<{ isPerson: boolean; gap: string; isSurer: boolean }> | undefined;
}): void {
  const last = joining && names.pop();
  if (!last) {
    names.push(name);
    return;
  }
  const isPerson = joining.isPerson || (last.entity === "PERSON" && PARTICLE_GAP.test(joining.gap));
  names.push(withWord({ last, name, isPerson, isSurer: joining.isSurer }));
}

/** Whether what stands between two found words joins them: "de" does, "in" only for one kind. */
function isOneName({
  gap,
  isBeside,
  isSameKind,
}: {
  gap: string;
  isBeside: boolean;
  isSameKind: boolean;
}): boolean {
  if (!JOINS.test(gap)) return false;
  return isSameKind || (isBeside && !BETWEEN_TWO.test(gap));
}

/** How much a word says of what its name is: an initial, less than the word it belongs to. */
function sayOf({ word, score }: { word: WordEvidence; score: number }): number {
  return word.token.shape === "initial" ? 0 : score;
}

/** A name with one more word: a full name is a person, else the word with the best score says. */
function withWord({
  last,
  name,
  isPerson,
  isSurer,
}: {
  last: LocalName;
  name: LocalName;
  isPerson: boolean;
  isSurer: boolean;
}): LocalName {
  const entity = isSurer ? name.entity : last.entity;
  return {
    start: last.start,
    end: name.end,
    entity: isPerson ? "PERSON" : entity,
    isSure: last.isSure || name.isSure,
  };
}
