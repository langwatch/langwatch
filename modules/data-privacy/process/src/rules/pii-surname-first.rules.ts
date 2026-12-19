/**
 * A surname written before a comma and a found name, whole: "DE LA CRUZ, Ana", "O'BRIEN, Sean".
 * The model's name rule joins only one plain word before the comma, so the rest is added here.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { readEscapedLineBreaks } from "./escaped-line-breaks.rules.ts";
import type { PresidioFinding } from "./pii-analysis.rules.ts";

const NAME_ENTITY = "PERSON";
const SURNAME_RULE_SCORE = 1;

/** Words of a surname before the one next to its comma. */
const MAX_LEADING_WORDS = 3;

/** Code units before a name in which its comma may stand. */
const COMMA_REACH = 80;

/** The comma and gap between a surname and the name after it, as the model's rule reads it. */
const GAP_BEFORE_NAME = /,[ \t]*\n?$/;

/** Words that join a surname in capitals, written in capitals or lower case: van der BERG. */
const PARTICLES: ReadonlySet<string> = new Set(
  `DE LA LAS LOS DEL DELLA DA DAS DO DOS DU DI LE LES VAN VON DER DEN TER TEN BIN IBN AL EL ST`.split(
    " ",
  ),
);

/** Capital words that are no surname: phrase words, headings, teams, company suffixes, days. */
const COMMON_CAPITAL_WORDS: ReadonlySet<string> = new Set(
  `A AN AND OR OF THE TO FROM BY FOR IN ON AT AS WITH VIA PER RE FW FWD CC IT IS ARE WAS BE NO
  NOT ALL ANY ABOUT AFTER BEFORE THEN WHEN WHERE WHAT WHICH WHO THIS THAT THESE THOSE INTO ONTO
  OVER UNDER PLEASE NOTE NOTICE URGENT IMPORTANT ATTENTION ATTN WARNING ERROR DEAR HELLO HI THANKS
  THANK REGARDS SUPPORT TEAM SALES SERVICE SERVICES CUSTOMER CLIENT ACCOUNT ACCOUNTS BILLING ADMIN
  OFFICE DEPARTMENT DEPT GROUP HELP DESK CORP INC LTD LLC GMBH COMPANY END START DONE OPEN CLOSED
  PENDING NEW OLD FINAL UPDATE REPORT TICKET ORDER INVOICE PAYMENT REFUND STATUS CALL MAIL EMAIL
  PHONE CHAT SYSTEM DATA PRODUCT PROJECT MANAGER OWNER LEAD HEAD CHIEF INFO TODAY TOMORROW MONDAY
  TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY
  AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER`.split(/\s+/),
);

/** Letters before a non-particle capital word of a surname: GARCIA LOPEZ, not SAP CRM. */
const MIN_LEADING_WORD_LETTERS = 4;

const LETTER = /^\p{L}$/u;
const JOIN = /^['’-]$/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}_]$/u;

/**
 * The findings and, for each name after "SURNAME, ", a name over the whole surname where the
 * surname is more than one word or holds an apostrophe or hyphen and no finding reaches its start.
 */
export function withWholeSurnames({
  text,
  findings,
}: {
  text: string;
  findings: readonly PresidioFinding[];
}): PresidioFinding[] {
  const view = readEscapedLineBreaks(text);
  const known = new Set(findings.map(keyOf));
  const added: PresidioFinding[] = [];
  for (const finding of findings) {
    if (finding.entity_type !== NAME_ENTITY) continue;
    const comma = commaOf({ view, finding });
    if (comma.kind === "none") continue;
    const surname = surnameOf({ view, commaAt: comma.at });
    if (surname.kind === "one-plain-word" || surname.start >= comma.coveredFrom) continue;
    const whole = {
      entity_type: NAME_ENTITY,
      start: surname.start,
      end: finding.end,
      score: SURNAME_RULE_SCORE,
    };
    if (known.has(keyOf(whole))) continue;
    known.add(keyOf(whole));
    added.push(whole);
  }
  if (added.length === 0) return [...findings];
  return [...findings, ...added].toSorted((a, b) => a.start - b.start || a.end - b.end);
}

function keyOf({ entity_type, start, end }: PresidioFinding): string {
  return `${entity_type}:${start}:${end}`;
}

/**
 * The comma of "Last, First" around a name: inside it where the model's rule joined the word
 * before, else right before it. `coveredFrom` is where the name already reaches.
 */
function commaOf({
  view,
  finding,
}: {
  view: string;
  finding: PresidioFinding;
}): Readonly<{ kind: "comma"; at: number; coveredFrom: number }> | Readonly<{ kind: "none" }> {
  const inside = view.slice(finding.start, finding.end).indexOf(",");
  if (inside > 0) return { kind: "comma", at: finding.start + inside, coveredFrom: finding.start };
  const before = view.slice(Math.max(0, finding.start - COMMA_REACH), finding.start);
  const gap = GAP_BEFORE_NAME.exec(before);
  if (!gap) return { kind: "none" };
  const at = finding.start - gap[0].length;
  return { kind: "comma", at, coveredFrom: at };
}

/** A surname before a comma, whole when it is more than one word or holds a join. */
type Surname = Readonly<{ kind: "whole"; start: number }> | Readonly<{ kind: "one-plain-word" }>;

/**
 * The surname ending at `commaAt`. The word next to the comma starts with a capital and reads as a
 * name. Words before it count only before a surname in capitals: particles, and capital words of
 * four letters or more that read as a name.
 */
function surnameOf({ view, commaAt }: { view: string; commaAt: number }): Surname {
  const words = wordsBefore({ view, end: commaAt });
  const last = words.at(-1);
  if (!last || !isSurnameWord(last.word)) return { kind: "one-plain-word" };
  let first = words.length - 1;
  while (isCapitals(last.word) && first > 0 && words.length - first <= MAX_LEADING_WORDS) {
    const word = words[first - 1]?.word ?? "";
    if (!isLeadingSurnameWord(word)) break;
    first--;
  }
  const surname = words.slice(first);
  const isWhole = surname.length > 1 || /['’-]/u.test(last.word);
  const start = surname[0]?.start;
  return isWhole && start !== undefined ? { kind: "whole", start } : { kind: "one-plain-word" };
}

/** A capitalised word of two letters or more whose last part reads as a name. */
function isSurnameWord(word: string): boolean {
  const lastPart = word.split(/['’-]/u).at(-1) ?? "";
  return /^\p{Lu}/u.test(word) && letterCount(word) >= 2 && readsAsName(lastPart);
}

function isLeadingSurnameWord(word: string): boolean {
  if (PARTICLES.has(word.toUpperCase())) return isCapitals(word) || word === word.toLowerCase();
  return isCapitals(word) && letterCount(word) >= MIN_LEADING_WORD_LETTERS && readsAsName(word);
}

function isCapitals(word: string): boolean {
  return word === word.toUpperCase() && word !== word.toLowerCase();
}

/** Not a common capital word, and a vowel or a letter outside ASCII, as no acronym like CRM has. */
function readsAsName(word: string): boolean {
  const upper = word.toUpperCase();
  return !COMMON_CAPITAL_WORDS.has(upper) && /[AEIOUY]|[^\p{ASCII}]/u.test(upper);
}

function letterCount(word: string): number {
  return Array.from(word).filter((char) => LETTER.test(char)).length;
}

/** The words, letters joined by apostrophes or hyphens, standing before `end` on one line. */
function wordsBefore({
  view,
  end,
}: {
  view: string;
  end: number;
}): { word: string; start: number }[] {
  const words: { word: string; start: number }[] = [];
  let to = end;
  while (words.length <= MAX_LEADING_WORDS) {
    const start = wordStart({ view, end: to });
    if (start === to || LETTER_OR_DIGIT.test(view.charAt(start - 1))) break;
    words.unshift({ word: view.slice(start, to), start });
    let gap = start;
    while (gap > 0 && (view.charAt(gap - 1) === " " || view.charAt(gap - 1) === "\t")) gap--;
    if (gap === start) break;
    to = gap;
  }
  return words;
}

function wordStart({ view, end }: { view: string; end: number }): number {
  let start = end;
  while (start > 0) {
    const char = view.charAt(start - 1);
    if (!LETTER.test(char) && !isJoinInWord({ view, at: start - 1, end })) break;
    start--;
  }
  return start;
}

/** Whether the apostrophe or hyphen at `at` joins two letters of one word. */
function isJoinInWord({ view, at, end }: { view: string; at: number; end: number }): boolean {
  if (at + 1 >= end || !JOIN.test(view.charAt(at))) return false;
  return LETTER.test(view.charAt(at - 1));
}
