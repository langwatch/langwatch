import { isRegisteredIban, ibanValid } from "./essentialPii.ts";
import { NAMED_ID_MARKER_ENTITY } from "./markers.ts";
import { BANK_CODE_NAMES, CITIZEN_NUMBER_NAMES, ID_NAMES, LINK_WORDS } from "./namedIdWords.ts";
import { nlBsnValid } from "./nationalIdChecks.ts";
import { isNamedNearby } from "./strictOnlyIds.ts";

/**
 * Identifiers with no fixed shape of their own, such as passport, driving licence, medical record
 * and customer numbers. Each is found only straight after the words that name it.
 */

/** What may stand between the name and the identifier: "number", "is", a colon, quotes. */
const LINK = `(?:[\\s"'\\\\*_:=#|()<>-]|(?:${LINK_WORDS.join("|")})(?![\\p{L}\\d])){1,30}`;

const NAMED = new RegExp(`(?<![\\p{L}\\d])(?:${ID_NAMES.join("|")})${LINK}`, "giu");
const NAMED_BANK_CODE = new RegExp(
  `(?<![\\p{L}\\d])(?:${BANK_CODE_NAMES.join("|")})${LINK}`,
  "giu",
);

/** Capitals and digits, where a part after a space or a full stop holds a digit; or one word. */
const ID_VALUE =
  /(?:[A-Z\d](?:[A-Z\d]|[-/](?=[A-Z\d])|[. ](?=[A-Z\d]{0,12}\d)){4,23}|[A-Za-z\d](?:[A-Za-z\d]|[-_/](?=[A-Za-z\d])){4,23})(?![-_/]?[\p{L}\d])/uy;
const BANK_CODE = /[A-Z]{6}[A-Z\d]{2}(?:[A-Z\d]{3})?(?![-_/]?[\p{L}\d])/uy;
const DATE =
  /^(?:\d{1,2}[-/. ]?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}[-/. ]?\d{2,4}|\d{4}[-/. ]\d{1,2}[-/. ]\d{1,2}|\d{1,2}[-/. ]\d{1,2}[-/. ]\d{2,4})$/i;

/** The start of a point in time, "2024-01-15T10", and an amount of money, "145.25". */
const TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}/;
const AMOUNT = /^\d{1,3}(?:\d{0,6}|(?:[ ,]\d{3})+)\.\d{2}$/;

/** An empty JSON value after the name, and the start of the next key: `:"","id":"`. */
const PAST_THE_VALUE = /:\s*(\\*")\s*\1\s*[,}]/;

const PLATE_NAME = /plate|placa|targa|kenteken|kennzeichen|nummernschild|immatriculation/i;

/** Three digits at least, or the two of a licence plate such as "AB-12-CD". */
function isIdentifier({ raw, words }: { raw: string; words: string }): boolean {
  const fewest = PLATE_NAME.test(words) ? 2 : 3;
  if (PAST_THE_VALUE.test(words)) return false;
  const isOther = [DATE, TIME, AMOUNT].some((expression) => expression.test(raw));
  return raw.replace(/\D/g, "").length >= fewest && !isOther;
}

/** Not `matchAll`: it copies the expression, and a copy of a large one is compiled anew. */
function matchesOf({ expression, text }: { expression: RegExp; text: string }): RegExpExecArray[] {
  const found: RegExpExecArray[] = [];
  expression.lastIndex = 0;
  for (let match = expression.exec(text); match; match = expression.exec(text)) found.push(match);
  return found;
}

function valuesAfter({
  text,
  named,
  value,
  isLeft = () => false,
}: {
  text: string;
  named: RegExp;
  value: RegExp;
  /** Whether the number after these words stays. */
  isLeft?: (found: Readonly<{ words: string; index: number }>) => boolean;
}): { raw: string; start: number; words: string }[] {
  const found = matchesOf({ expression: named, text }).flatMap(({ 0: words, index }) => {
    if (isLeft({ words, index })) return [];
    const start = index + words.length;
    const read = new RegExp(value);
    read.lastIndex = start;
    const raw = read.exec(text)?.[0];
    return raw === undefined ? [] : [{ raw, start, words }];
  });
  // "MRN MRN-1234567" names the number twice; the whole of it counts.
  return found.filter(({ start }, index) => {
    const before = found[index - 1];
    return before === undefined || start >= before.start + before.raw.length;
  });
}

/** An IBAN written in groups of four, up to where its country's length ends. */
const GROUPED_IBAN = /\b[A-Z]{2}\d{2}(?:[ -][A-Z\d]{4}){2,7}(?:[ -][A-Z\d]{1,3})?(?![A-Z\d])/g;

function groupedIbans(text: string): { raw: string; start: number }[] {
  return numbersIn({
    text,
    expression: GROUPED_IBAN,
    partOf: (groups) =>
      Array.from(groups.matchAll(/[ -]|$/g), ({ index }) => groups.slice(0, index)).find(
        (iban) => isRegisteredIban(iban) && ibanValid(iban.replaceAll("-", "")),
      ),
  });
}

/** The valid numbers in groups: one with wrong check digits hides no number that starts in it. */
function numbersIn({
  text,
  expression,
  partOf,
}: {
  text: string;
  expression: RegExp;
  /** The part of the groups that is the number, or nothing. */
  partOf: (groups: string) => string | undefined;
}): { raw: string; start: number }[] {
  const found: { raw: string; start: number }[] = [];
  const scan = new RegExp(expression);
  for (let match = scan.exec(text); match; match = scan.exec(text)) {
    const start = match.index;
    const raw = partOf(match[0]);
    if (raw !== undefined) found.push({ raw, start });
    // The groups may run into the next number, so the search goes on where this one ends.
    scan.lastIndex = start + (raw?.length ?? 1);
  }
  return found;
}

/** A Dutch citizen service number, as nine digits or in groups: order numbers look like it too. */
const CITIZEN_NUMBER = /(?<![\d.,-])(?:\d{3}[ .]?\d{3}[ .]?\d{3}|\d{4} \d{2} \d{3})(?![.,-]?\d)/g;

function citizenNumbers(text: string): { raw: string; start: number }[] {
  return numbersIn({
    text,
    expression: CITIZEN_NUMBER,
    partOf: (raw) => (nlBsnValid(raw) ? raw : undefined),
  }).filter(({ raw, start }) =>
    isNamedNearby({
      text,
      range: { start, end: start + raw.length },
      words: CITIZEN_NUMBER_NAMES,
    }),
  );
}

const CUSTOMER_ID = /^customer[_-]?id(?![a-z])/i;

/** Traces are grouped by the customer id in their metadata, so it has to stay readable there. */
const METADATA = /^(?:metadata|langwatch\.(?:metadata|trace))$/i;

/** The trace's own customer id also comes as an attribute of its own. */
const TRACE_CUSTOMER_ID =
  /^(?:langwatch\.|metadata\.|langwatch\.(?:metadata|trace)\.)?customer[_-]?id$/i;

/** The longest attribute value read as one number under the attribute's own name. */
const MAX_NAMED_VALUE_LENGTH = 64;

/** A short value written after the last part of its attribute's name, as a sentence would be. */
function labelOf({ text, attributeName }: { text: string; attributeName: string }): string {
  const name = attributeName.slice(attributeName.lastIndexOf(".") + 1);
  const isRead = text.length <= MAX_NAMED_VALUE_LENGTH && !TRACE_CUSTOMER_ID.test(attributeName);
  return isRead ? `${name}: ` : "";
}

/** How many objects and lists of a JSON text are open at each place, asked in order. */
function depthIn(text: string): (at: number) => number {
  let read = 0;
  let depth = 0;
  return (at) => {
    for (; read < at; read += 1) {
      const sign = text[read] ?? "";
      if (sign === "{" || sign === "[") depth += 1;
      else if (sign === "}" || sign === "]") depth -= 1;
    }
    return depth;
  };
}

/**
 * The identifiers that the essential patterns leave: a number straight after the words that name
 * it, an IBAN in groups, and a Dutch citizen service number near its name. The attribute that
 * holds the text names it too.
 */
export function findNamedIds({
  text: value,
  attributeName = "",
}: {
  text: string;
  attributeName?: string | undefined;
}): { entity: string; start: number; end: number }[] {
  const label = labelOf({ text: value, attributeName });
  const text = label + value;
  const depthAt = depthIn(text);
  // Only the metadata's own field groups traces; the one of an object inside it is any number.
  const isLeft = ({ words, index }: { words: string; index: number }) =>
    METADATA.test(attributeName) && CUSTOMER_ID.test(words) && depthAt(index) <= 1;
  const named = [
    ...valuesAfter({ text, named: NAMED, value: ID_VALUE, isLeft }).filter(isIdentifier),
    ...valuesAfter({ text, named: NAMED_BANK_CODE, value: BANK_CODE }).filter(
      ({ words }) => !PAST_THE_VALUE.test(words),
    ),
  ];
  return [
    { entity: "NL_BSN", found: citizenNumbers(text) },
    { entity: "IBAN_CODE", found: groupedIbans(text) },
    { entity: NAMED_ID_MARKER_ENTITY, found: named },
  ].flatMap(({ entity, found }) =>
    found
      .map(({ raw, start }) => ({ raw, start: start - label.length }))
      .filter(({ start }) => start >= 0)
      .map(({ raw, start }) => ({ entity, start, end: start + raw.length })),
  );
}
