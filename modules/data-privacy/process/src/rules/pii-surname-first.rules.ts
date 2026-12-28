/**
 * "VAN DER BERG, Jan": the model often finds only "Jan" or "BERG, Jan". For a person found
 * after a comma this adds the whole name, from the first letter of the surname before it.
 */
import { readEscapedLineBreaks } from "./escaped-line-breaks.rules.ts";
import type { PresidioFinding } from "./pii-analysis.rules.ts";
import type { TextRange } from "./pii-name-rule.rules.ts";
import { ORDINARY_WORDS } from "./pii-named-patterns.rules.ts";

/** How far back a surname is looked for, and of how many words it can be. */
const LOOK_BACK = 100;
const MOST_WORDS = 7;

/** Small words that may stand first in a surname of several words. */
const OPENING_PARTICLES: ReadonlySet<string> = new Set(
  (
    "van von vande dal vom zu zum zur der den de del della dello degli dei di da das do dos " +
    "du des la las le les lo los el al ter ten te 't bin ibn bint abu ben bar af av st saint " +
    "san santa mac mc ó ní ua"
  ).split(" "),
);
/** Small words that may stand further on in one. */
const INNER_PARTICLES: ReadonlySet<string> = new Set([
  ...OPENING_PARTICLES,
  ..."dem y e i und in op a en het tot".split(" "),
]);
/** Stand before a comma in headings, labels and places, and are no surnames. */
const NO_SURNAMES: ReadonlySet<string> = new Set([
  ...ORDINARY_WORDS,
  ...(
    "co founder vice deputy ex non anti pre semi multi sub x ray city town ville junior " +
    "senior jr sr phd msc bsc ba ma md mba esq rn cpa buenos aires janeiro paulo salvador " +
    "francisco diego"
  ).split(" "),
]);
/** Particles that only surnames have, so even an ordinary word after one is a surname. */
const ONLY_IN_SURNAMES: ReadonlySet<string> = new Set(
  "van von vande vander ter ten dal del della dello di da do dos du de le la mac mc ben".split(" "),
);
/** Before a place, so what follows it is no surname. */
const PLACE_WORDS: ReadonlySet<string> = new Set(
  "in at near of to from around en à a nach aus près cerca presso em naar uit bij te".split(" "),
);
/** Words of a sentence after which a surname that starts with a small word can stand. */
const BEFORE_SURNAME: ReadonlySet<string> = new Set(
  (
    "by to for with and also see via per or as is was saw met not from " +
    "door aan voor met en ook zie of als durch für mit und auch siehe oder"
  ).split(" "),
);

/** What may stand between a surname and a first name: a comma, some spaces, one line break. */
const COMMA = ",[ \\t\\u00a0]{0,40}(?:\\r?\\n[ \\t\\u00a0]{0,40})?";
const COMMA_REACH = 84;
const COMMA_BEFORE = new RegExp(`${COMMA}$`, "u");
const COMMA_INSIDE = new RegExp(`${COMMA}\\p{L}`, "u");
const BREAK_FIRST = /^[ \t\u00a0]*[\r\n]/u;
const WORD = /[^\s]{1,60}/gu;
const LINE_BREAK = /[\n\r\u2028\u2029]/u;
/** Signs that open a value: they stand before a surname and are no part of it. */
const OPENING_SIGNS = /^.{0,40}["“”‘«»„([{<>|:;=*_#/\\,.]/u;
/** So does a straight quote, as in "'GARCIA"; the one of "'t Hart" and "O'Neill" is a letter's. */
const OPENING_QUOTE = /^['’](?=\p{Lu}[\p{L}\p{M}'’])/u;
const ALL_CAPITALS = /^(?:\p{Lu}\p{M}{0,2}){1,40}(?:['’-](?:\p{Lu}\p{M}{0,2}){1,40}){0,4}$/u;
const SMALL_START = "(?:[dlDL]['’]|[aA][lnrsd]-|[eE]l-|['’]t-?|[hnt](?=\\p{Lu}))?";
const PART = "\\p{Lu}['’]?[\\p{L}\\p{M}]{0,30}";
const AS_WRITTEN = new RegExp(`^${SMALL_START}${PART}(?:['’-][\\p{L}\\p{M}]{1,30}){0,4}$`, "u");
const UNCASED = /^[\p{Lo}\p{M}]{1,30}(?:['’׳-][\p{Lo}\p{M}]{1,30}){0,4}$/u;
const GENITIVE = /['’][sS]$/u;
const JOINED = /[\p{L}\p{M}]['’׳-]\p{L}/u;

/** The widest space between two words of one surname; more stands between two columns. */
const WIDEST_SPACE = 8;

function isApart({ word, next }: { word: Word; next: Word }): boolean {
  return next.start - word.end > WIDEST_SPACE;
}

type SurnamePlace = Readonly<{ text: string; comma: number; end: number }>;
type Word = TextRange & Readonly<{ word: string; small: string; opensValue: boolean }>;

/** The words of the line that ends at `end`, without the signs that stand before them. */
function wordsBefore({ text, end }: { text: string; end: number }): Word[] {
  const from = Math.max(0, end - LOOK_BACK);
  const line = text.slice(from, end).split(LINE_BREAK).at(-1) ?? "";
  const lineStart = end - line.length;
  return [...line.matchAll(WORD)].flatMap((match) => {
    const marks = OPENING_SIGNS.exec(match[0])?.[0].length ?? 0;
    const signs = marks + (OPENING_QUOTE.test(match[0].slice(marks)) ? 1 : 0);
    const word = match[0].slice(signs);
    const start = lineStart + match.index + signs;
    const isCut = match.index === 0 && lineStart === from && from > 0 && signs === 0;
    const small = word.normalize("NFC").toLowerCase();
    return isCut ? [] : [{ word, small, start, end: start + word.length, opensValue: signs > 0 }];
  });
}

/** "PSD-Porto": letters of an organisation before a hyphen. */
const ORGANISATION = /^\p{Lu}{2,}-\p{Lu}\p{Ll}/u;

const isNameShaped = ({ word }: Word): boolean =>
  (AS_WRITTEN.test(word) || UNCASED.test(word)) && !GENITIVE.test(word) && !ORGANISATION.test(word);

const isSurnameWord = (found: Word): boolean =>
  isNameShaped(found) &&
  !NO_SURNAMES.has(found.small) &&
  !(found.small.includes("-") && found.small.split("-").every((part) => NO_SURNAMES.has(part)));

/** "Del Rio", "van der Ende": an ordinary word that a particle makes a surname. */
function hasOwnParticle(words: readonly Word[]): boolean {
  const last = words.at(-1);
  let at = words.length - 2;
  while (at > 0 && ["der", "den", "de", "het"].includes(words[at]?.small ?? "")) {
    if (ONLY_IN_SURNAMES.has(words[at - 1]?.small ?? "")) at--;
    else break;
  }
  const particle = words[at];
  if (!last || last.opensValue || !particle || !isNameShaped(last)) return false;
  const isWritten = /^(?:v[ao]n|\p{Lu})/u.test(particle.word);
  return isWritten && ONLY_IN_SURNAMES.has(particle.small);
}

/** How many of the last words make up the surname, before it is known where it may start. */
function chainOf(words: readonly Word[]): Word[] {
  const last = words.at(-1);
  if (!last || !(isSurnameWord(last) || hasOwnParticle(words))) return [];
  const isCapitals = ALL_CAPITALS.test(last.word);
  const chain = [last];
  for (const word of words.slice(0, -1).toReversed()) {
    const next = chain[0];
    if (!next || next.opensValue || chain.length === MOST_WORDS || isApart({ word, next })) break;
    const isParticle = INNER_PARTICLES.has(word.small);
    if (UNCASED.test(word.word)) break;
    const isSameWriting = ALL_CAPITALS.test(word.word) === isCapitals;
    if (!isParticle && !(isSameWriting && isSurnameWord(word))) break;
    chain.unshift(word);
  }
  const first = chain.findIndex(
    ({ small }) => !INNER_PARTICLES.has(small) || OPENING_PARTICLES.has(small),
  );
  return chain.slice(first);
}

/** Whether a surname can start here, given the word before it on the same line. */
function mayStart({ chain, before }: { chain: readonly Word[]; before?: Word }): boolean {
  const first = chain[0];
  if (!first || first.opensValue || before === undefined) return first !== undefined;
  if (!/\p{L}/u.test(before.word)) return true;
  if (BEFORE_SURNAME.has(before.small)) return true;
  if (PLACE_WORDS.has(before.small)) return false;
  const hasParticle = OPENING_PARTICLES.has(first.small);
  return !hasParticle || ALL_CAPITALS.test(first.word);
}

/** "Peter Holm, Flemming Vik" is a list of two people: both sides are whole names. */
function isListOfPeople({ chain, after }: { chain: readonly Word[]; after: string }): boolean {
  const isPlain = chain.length > 1 && !OPENING_PARTICLES.has(chain[0]?.small ?? "");
  return isPlain && !ALL_CAPITALS.test(chain[0]?.word ?? "") && /\p{L}[ \t]+\p{L}/u.test(after);
}

/** "Acme Support,\nJan" ends a line; only a particle or capitals make it a surname all the same. */
function mayGoOver({ chain, after }: { chain: readonly Word[]; after: string }): boolean {
  if (!BREAK_FIRST.test(after)) return true;
  const [first] = chain;
  return (
    first !== undefined && (OPENING_PARTICLES.has(first.small) || ALL_CAPITALS.test(first.word))
  );
}

/** The start of the surname that ends at the comma, or -1 where that is a plain word or no name. */
function surnameStart({ text, comma, end }: SurnamePlace): number {
  const words = wordsBefore({ text, end: comma });
  if (words.at(-1)?.end !== comma) return -1;
  const chain = chainOf(words);
  const [first] = chain;
  if (!first || (chain.length === 1 && !JOINED.test(first.word))) return -1;
  const after = text.slice(comma + 1, end);
  if (isListOfPeople({ chain, after }) || !mayGoOver({ chain, after })) return -1;
  return mayStart({ chain, before: words.at(-chain.length - 1) }) ? first.start : -1;
}

/** The comma between surname and first name: right before the finding, inside it, or -1. */
function commaOf({ text, start, end }: TextRange & { text: string }): number {
  const before = COMMA_BEFORE.exec(text.slice(Math.max(0, start - COMMA_REACH), start));
  if (before) return start - before[0].length;
  const inside = text.slice(start, Math.min(end, start + LOOK_BACK)).search(COMMA_INSIDE);
  return inside > 0 ? start + inside : -1;
}

const keyOf = ({ start, end }: TextRange) => `${start}:${end}`;

/** All given findings, followed by one for each person whose surname was found in part. */
export function withWholeSurnames({
  text,
  findings,
}: {
  text: string;
  findings: readonly PresidioFinding[];
}): PresidioFinding[] {
  const persons = findings.filter(({ entity_type }) => entity_type === "PERSON");
  if (persons.length === 0) return [...findings];
  const view = readEscapedLineBreaks(text);
  const known = new Set(persons.map(keyOf));
  const byStart = persons.toSorted((a, b) => a.start - b.start);
  const added: PresidioFinding[] = [];
  let [next, reached] = [0, 0];
  for (const { start: from, end } of byStart) {
    const comma = commaOf({ text: view, start: from, end });
    const start = comma < 0 ? -1 : surnameStart({ text: view, comma, end });
    if (start < 0 || start >= from) continue;
    // Starts of surnames come in the order of the findings, so one pass over them is enough.
    for (; (byStart[next]?.start ?? Infinity) <= start; next++) {
      reached = Math.max(reached, byStart[next]?.end ?? 0);
    }
    const range = { start, end };
    if (reached >= comma || known.has(keyOf(range))) continue;
    known.add(keyOf(range));
    added.push({ entity_type: "PERSON", ...range, score: 1 });
  }
  return [...findings, ...added];
}
