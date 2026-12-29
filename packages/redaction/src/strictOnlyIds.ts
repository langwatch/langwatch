import { CONTEXT_WINDOW } from "./essentialPii.ts";

/**
 * Patterns for the identifiers that only the strict analyzer found: Australian company and
 * Medicare numbers, and Indian vehicle, voter and passport numbers. Each needs a word near it
 * that says what it is, since the numbers alone are common.
 */
export type StrictOnlyIdRecognizer = Readonly<{
  entity: string;
  regex: RegExp;
  validate?: (raw: string) => boolean;
  contextRequired: true;
  contextWords: string[];
}>;

const ACN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 1];
const MEDICARE_WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9];

function digitsOf(raw: string): number[] {
  return Array.from(raw.replace(/\D/g, ""), Number);
}

function weightedSum({ digits, weights }: { digits: number[]; weights: number[] }): number {
  return weights.reduce((sum, weight, index) => sum + weight * (digits[index] ?? 0), 0);
}

/** An Australian company number ends in the digit that completes its weighted sum to ten. */
export function acnValid(raw: string): boolean {
  const digits = digitsOf(raw);
  const sum = weightedSum({ digits, weights: ACN_WEIGHTS });
  return digits.length === 9 && digits[8] === (10 - (sum % 10)) % 10;
}

/** A Medicare number's ninth digit checks the eight before it; the card's issue number follows. */
export function medicareValid(raw: string): boolean {
  const digits = digitsOf(raw);
  const isLength = digits.length === 10 || digits.length === 11;
  return isLength && digits[8] === weightedSum({ digits, weights: MEDICARE_WEIGHTS }) % 10;
}

/** Whether a word can end or start at `at`: a sign, or a capital as in `acnNumber`, `ACNNumber`. */
function isWordEdge({ text, at }: { text: string; at: number }): boolean {
  const before = text.charAt(at - 1);
  const after = text.charAt(at);
  if (!/\p{L}/u.test(before) || !/\p{L}/u.test(after)) return true;
  if (!/\p{Lu}/u.test(after)) return false;
  return /\p{Ll}/u.test(before) || /\p{Ll}/u.test(text.charAt(at + 1));
}

/** Whether one of the words, or its plural, stands near the range as a word of its own. */
export function isNamedNearby({
  text,
  range,
  words,
}: {
  text: string;
  range: { start: number; end: number };
  words: readonly string[];
}): boolean {
  const near = [
    { from: Math.max(0, range.start - CONTEXT_WINDOW), to: range.start },
    { from: range.end, to: range.end + CONTEXT_WINDOW },
  ];
  const isWord = ({ start, end }: { start: number; end: number }) => {
    if (!isWordEdge({ text, at: start })) return false;
    if (isWordEdge({ text, at: end })) return true;
    return /s/i.test(text.charAt(end)) && isWordEdge({ text, at: end + 1 });
  };
  return near.some(({ from, to }) =>
    Array.from(text.slice(from, to).matchAll(new RegExp(words.join("|"), "gi"))).some(
      ({ 0: word, index }) => isWord({ start: from + index, end: from + index + word.length }),
    ),
  );
}

/** The strict-only identifiers of a text: a valid number with a word near it that names it. */
export function findStrictOnlyIds(text: string): { entity: string; start: number; end: number }[] {
  return STRICT_ONLY_ID_RECOGNIZERS.flatMap(({ entity, regex, validate, contextWords }) =>
    Array.from(text.matchAll(regex)).flatMap(({ 0: raw, index: start }) => {
      if (validate && !validate(raw)) return [];
      const range = { start, end: start + raw.length };
      const isNamed = isNamedNearby({ text, range, words: contextWords });
      return isNamed ? [{ entity, ...range }] : [];
    }),
  );
}

export const STRICT_ONLY_ID_RECOGNIZERS: readonly StrictOnlyIdRecognizer[] = [
  {
    entity: "AU_ACN",
    regex: /\b\d{3} ?\d{3} ?\d{3}\b/g,
    validate: acnValid,
    contextRequired: true,
    contextWords: ["acn", "australian company number"],
  },
  {
    entity: "AU_MEDICARE",
    regex: /\b[2-6]\d{3}[ -]?\d{5}[ -]?\d(?:[ /-]?\d)?\b/g,
    validate: medicareValid,
    contextRequired: true,
    contextWords: ["medicare"],
  },
  {
    // The state, the district, the series and the number: `MH 12 AB 1234`.
    entity: "IN_VEHICLE_REGISTRATION",
    regex:
      /\b(?:A[NPRS]|BR|C[GH]|D[DLN]|G[AJ]|H[PR]|J[HK]|K[AL]|L[AD]|M[HLNPZ]|NL|O[DR]|P[BY]|RJ|SK|T[GNRS]|U[AKP]|WB)[ -]?\d{1,2}[ -]?[A-Z]{1,3}[ -]?\d{4}\b/g,
    contextRequired: true,
    contextWords: ["vehicle", "registration", "number plate", "licence plate", "rto"],
  },
  {
    entity: "IN_VOTER",
    regex: /\b[A-Z]{3}\d{7}\b/g,
    contextRequired: true,
    contextWords: ["voter", "epic", "election commission"],
  },
  {
    entity: "IN_PASSPORT",
    regex: /\b[A-PR-WY][1-9]\d ?\d{4}[1-9]\b/g,
    contextRequired: true,
    contextWords: ["passport"],
  },
];
