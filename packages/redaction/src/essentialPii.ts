import type { CountryCode } from "libphonenumber-js";

import { isBitcoinAddress } from "./bitcoinAddress.ts";
import { isIdentifierShapedValue, MAX_IDENTIFIER_LENGTH } from "./identifierHoldout.ts";
import {
  beyondDecoded,
  CUT_REACH,
  type JsonReading,
  MAX_SCAN_LENGTH,
  mergeRanges,
  rangeInView,
  sourceRange,
  TextScan,
} from "./jsonEscapes.ts";
import { formatPiiMarker } from "./markers.ts";
import { NATIONAL_ID_SCAN_ENTITIES } from "./nationalIdFormats.ts";
import { aadhaarValid, cpfValid } from "./nationalIds.ts";
import { scanNationalIds } from "./nationalIdScan.ts";
import { PhoneSearch } from "./phoneSearch.ts";
import { inOneGo, inTurns, pauseIn, type ScanSteps } from "./scanSteps.ts";
import { partOfReading, type ReadingScan, ScanProgress, TextPart } from "./textPart.ts";

/**
 * Native, lightweight redaction for the "essential" PII level (emails, phones, cards, IPs,
 * IBANs, national IDs), run in-process per span so projects on the default level stop calling
 * the external analysis service. Names and locations need ML NER and stay at "strict".
 */

/** What a slice of a longer text holds: the phone library is slow on a long list of numbers. */
const SLICE_LENGTH = 4 * CUT_REACH;
export const CONTEXT_WINDOW = 50;

export { ESSENTIAL_PII_ENTITIES } from "./piiEntities.ts";

/** One recognizer hit: the matched text and where it starts, its own entity when a scan says. */
interface RecognizerMatch {
  raw: string;
  index: number;
  entity?: string;
  isSelfProving?: boolean;
}

/** A recognizer finds its hits either with a global regex or with its own linear scan. */
type RecognizerFinder =
  | { regex: RegExp; scan?: never }
  | {
      scan: (input: { part: Part; allowed: ReadonlySet<string> | null }) => RecognizerMatch[];
      regex?: never;
    };

type Recognizer = RecognizerFinder & {
  entity: string;
  /** Every entity a scan's matches may carry, when it reports more than `entity`. */
  entities?: readonly string[];
  /**
   * A literal the regex cannot match without, checked via `String.includes` before the regex
   * runs to skip its backtracking cost on non-matching text. Getting it wrong silently stops
   * redacting real data, so `essentialPii.prefilter.unit.test.ts` proves each one.
   */
  requiresSubstring?: string;
  /** Checksum/structure check on the raw match; a falsey result drops the candidate. */
  validate?: (raw: string) => boolean;
  /** Low-confidence patterns only fire when one of these words is within the window. */
  contextRequired?: boolean;
  contextWords?: string[];
  /**
   * The match proves itself (checksum or unambiguous marker) — only then does a
   * recognizer keep running on an identifier-shaped value. Shape alone is not
   * proof: bitcoin and card once matched on shape and hit machine identifiers.
   */
  isSelfProving?: boolean;
};

function luhnValid(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const UATP_LENGTH = 15;
const MASTERCARD_SERIES_FIRST = 2221;
const MASTERCARD_SERIES_LAST = 2720;
const MASTERCARD_SERIES_LENGTH = 16;

/**
 * Whether a card scheme could have issued this number AT THIS LENGTH: guards
 * against Unix-timestamp digit runs that pass Luhn (UATP and Mastercard's
 * 2-series are gated on length precisely to keep those collisions excluded).
 */
function issuedCardRange(digits: string): boolean {
  const first = digits.charCodeAt(0) - 48;
  if (first === 1) return digits.length === UATP_LENGTH;
  if (first === 2) {
    if (digits.length !== MASTERCARD_SERIES_LENGTH) return false;
    const series = Number(digits.slice(0, 4));
    return series >= MASTERCARD_SERIES_FIRST && series <= MASTERCARD_SERIES_LAST;
  }
  return true;
}

/**
 * Whether a digit run is a plausible payment card (length, issuer range, and
 * Luhn). Luhn alone is not proof — one random digit run in ten passes it — so
 * the issuer range is what makes CREDIT_CARD's self-proving flag honest.
 */
function creditCardValid(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  return issuedCardRange(digits) && luhnValid(raw);
}

/**
 * Whether an IBAN's length and check digits are right. Spaces are ignored; a caller removes any
 * other separator, such as a hyphen, first. Its country is not checked: see `isRegisteredIban`.
 */
export function ibanValid(raw: string): boolean {
  const compact = raw.replace(/\s/g, "").toUpperCase();
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const value = code >= 65 && code <= 90 ? (code - 55).toString() : ch; // A-Z -> 10..35
    for (const digitChar of value) {
      remainder = (remainder * 10 + (digitChar.charCodeAt(0) - 48)) % 97;
    }
  }
  return remainder === 1;
}

/**
 * An AWS ARN; its `::` empty fields (region, account) look like IPv6 to the IP recognizer. A `=`
 * or `,` stays in the ARN unless it starts a `key=` pair, so a value after the ARN is still read.
 */
const AWS_ARN =
  /\b(arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:\d{0,12}:)(?:[\w+.@:/-]|[=,](?![\w.-]*=))+/g;

/** Each ARN, with where its structural fields end and its resource (it may hold an IP) starts. */
type AwsArnRange = ProtectedRange & { headerEnd: number };

function findAwsArnRanges(text: string): AwsArnRange[] {
  if (!text.includes("arn:aws")) return [];
  return [...text.matchAll(AWS_ARN)].map((m) => ({
    start: m.index,
    headerEnd: m.index + (m[1]?.length ?? 0),
    end: m.index + m[0].length,
  }));
}

/** A false IP match starts in an ARN's empty `::` fields; one in the resource path is real. */
function isArnFieldMatch(span: Span, arnRanges: readonly AwsArnRange[]): boolean {
  return arnRanges.some(
    (arn) => span.start >= arn.start && span.start < arn.headerEnd && span.end <= arn.end,
  );
}

function ipv6Plausible(raw: string): boolean {
  if (raw.includes("::")) return true;
  if (/[a-fA-F]/.test(raw)) return true;
  return raw.split(":").length === 8;
}

/** `[A-Za-z0-9._%+-]`, the characters an address's local part may hold; `@` is not one. */
function isEmailLocalCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 46 ||
    code === 95 ||
    code === 37 ||
    code === 43 ||
    code === 45
  );
}

/** The domain half of `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`, tried just after an `@`. */
const EMAIL_DOMAIN = /[A-Za-z0-9.-]+\.[A-Za-z]{2,}/y;

/**
 * The matches `matchAll` of that pattern finds, in one pass: the regex retried every start of
 * a long local-part run (quadratic; a 250k value froze a worker). The domain match does not
 * depend on where the local part starts, so each `@` is tried once. Spec: pii-redaction.feature.
 */
function findEmailAddresses(part: Part): RecognizerMatch[] {
  const { around, textAt } = part;
  const matches: RecognizerMatch[] = [];
  let from = part.startOf(findEmailAddresses) + textAt;
  let at = nextAtSign(part, from);
  while (at !== -1) {
    let start = at;
    while (start > from && isEmailLocalCode(around.charCodeAt(start - 1))) start--;
    EMAIL_DOMAIN.lastIndex = at + 1;
    if (start < at && EMAIL_DOMAIN.test(around)) {
      from = EMAIL_DOMAIN.lastIndex;
      matches.push({ raw: around.slice(start, from), index: start - textAt });
      part.readTo(findEmailAddresses, from - textAt);
      at = nextAtSign(part, from);
    } else {
      at = nextAtSign(part, at + 1);
    }
  }
  return matches;
}

/**
 * The next `@` of an address that starts in the part: one in the part, or the one after the run of
 * address characters over its end, which is walked once however many parts it covers.
 */
function nextAtSign(part: Part, index: number): number {
  const { text, around, textAt, until, progress } = part;
  const found = text.indexOf("@", index - textAt);
  if (found !== -1 && found < until) return found + textAt;
  const partEnd = until + textAt;
  if (partEnd >= around.length || !isEmailLocalCode(around.charCodeAt(partEnd - 1))) return -1;
  if (progress.addressRunEnd >= partEnd) return -1;
  let runEnd = partEnd;
  while (runEnd < around.length && isEmailLocalCode(around.charCodeAt(runEnd))) runEnd++;
  progress.addressRunEnd = runEnd;
  return index <= runEnd && around[runEnd] === "@" ? runEnd : -1;
}

const RECOGNIZERS: Recognizer[] = [
  {
    entity: "EMAIL_ADDRESS",
    scan: ({ part }) => findEmailAddresses(part),
    isSelfProving: true,
  },
  {
    entity: "IP_ADDRESS",
    regex: /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g,
  },
  {
    entity: "IP_ADDRESS",
    regex: /\b(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}\b/g,
    requiresSubstring: ":",
    validate: ipv6Plausible,
  },
  {
    entity: "CREDIT_CARD",
    regex: /\b\d(?:[ -]?\d){12,18}\b/g,
    validate: creditCardValid,
    isSelfProving: true,
  },
  {
    entity: "IBAN_CODE",
    regex: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g,
    validate: ibanValid,
    isSelfProving: true,
  },
  // An Ethereum address is the literal `0x` followed by exactly forty hex
  // characters. The prefix is the proof here: a trace id, a span id and a digest
  // are bare hex, so none of them carries it, and the `requiresSubstring` gate
  // means the pattern is not even scanned for on text without it.
  {
    entity: "CRYPTO",
    regex: /\b0x[a-fA-F0-9]{40}\b/g,
    requiresSubstring: "0x",
    isSelfProving: true,
  },
  // Bitcoin, legacy (`1…`/`3…`) and segwit (`bc1…`). The pattern alone is a
  // SHAPE that roughly one in sixty random hex strings fits (i.e. OTel trace
  // ids); `isBitcoinAddress` verifies the checksum so a match is proof, not a
  // guess. Segwit is written twice (not with an `i` flag) to keep the two
  // case-classes from mixing confusable glyphs base58 excludes.
  {
    entity: "CRYPTO",
    regex: /\b(?:bc1[a-z0-9]{25,62}|BC1[A-Z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/g,
    validate: isBitcoinAddress,
    isSelfProving: true,
  },
  // Hyphenated US SSN is distinctive enough to fire without context.
  { entity: "US_SSN", regex: /\b\d{3}-\d{2}-\d{4}\b/g },
  // A bare nine-digit run is ambiguous (SSN / bank / passport); require context.
  {
    entity: "US_SSN",
    regex: /\b\d{9}\b/g,
    contextRequired: true,
    contextWords: ["ssn", "social security", "social", "taxpayer"],
  },
  {
    entity: "US_ITIN",
    regex: /\b9\d{2}[- ]?\d{2}[- ]?\d{4}\b/g,
    contextRequired: true,
    contextWords: ["itin", "taxpayer", "individual taxpayer"],
  },
  {
    entity: "US_PASSPORT",
    regex: /\b[A-Z0-9]\d{8}\b/g,
    contextRequired: true,
    contextWords: ["passport"],
  },
  {
    entity: "US_BANK_NUMBER",
    regex: /\b\d{8,17}\b/g,
    contextRequired: true,
    contextWords: ["account number", "account #", "routing", "bank account", "iban"],
  },
  {
    entity: "US_DRIVER_LICENSE",
    regex: /\b[A-Z]\d{6,8}\b/g,
    contextRequired: true,
    contextWords: ["driver", "license", "licence", "dl number"],
  },
  {
    entity: "MEDICAL_LICENSE",
    regex: /\b[A-Za-z]{2}\d{7}\b/g,
    contextRequired: true,
    contextWords: ["dea", "medical license", "medical licence", "license"],
  },
  {
    entity: "UK_NHS",
    regex: /\b\d{3}[ -]?\d{3}[ -]?\d{4}\b/g,
    contextRequired: true,
    contextWords: ["nhs"],
  },
  {
    entity: "SG_NRIC_FIN",
    regex: /\b[STFGM]\d{7}[A-Z]\b/g,
    contextRequired: true,
    contextWords: ["nric", "fin", "singapore"],
  },
  {
    entity: "AU_ABN",
    regex: /\b\d{2}[ ]?\d{3}[ ]?\d{3}[ ]?\d{3}\b/g,
    contextRequired: true,
    contextWords: ["abn", "australian business number"],
  },
  {
    entity: "AU_TFN",
    regex: /\b\d{3}[ ]?\d{3}[ ]?\d{3}\b/g,
    contextRequired: true,
    contextWords: ["tfn", "tax file number"],
  },
  // Indian PAN has a fixed, distinctive shape.
  { entity: "IN_PAN", regex: /\b[A-Z]{5}\d{4}[A-Z]\b/g },
  {
    entity: "IN_AADHAAR",
    regex: /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g,
    contextRequired: true,
    contextWords: ["aadhaar", "aadhar", "uidai"],
  },
  // Aadhaar as printed, in 4-4-4 groups, fires on its Verhoeff check digit without a context
  // word. Not self-proving: one random number in ten passes Verhoeff, too weak to override the
  // identifier hold-out. A bare twelve-digit run stays behind the context word above.
  {
    entity: "IN_AADHAAR",
    regex: /(?<!\d[ -])\b[2-9]\d{3}([ -])\d{4}\1\d{4}\b(?![ -]\d)/g,
    validate: aadhaarValid,
  },
  // Brazilian CPF: 11 digits, written `123.456.789-09` or bare. The two check
  // digits make it self-validating, so it fires on the checksum alone.
  {
    entity: "BR_CPF",
    regex: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g,
    validate: cpfValid,
    isSelfProving: true,
  },
  // National ID and tax numbers of many countries, found in one pass by their check digits;
  // each match names its own entity. See nationalIdScan.ts.
  {
    entity: "NATIONAL_ID",
    entities: NATIONAL_ID_SCAN_ENTITIES,
    scan: ({ part, allowed }) =>
      scanNationalIds({ text: part.text, allowed }).filter(({ index }) => part.holds(index)),
  },
];

interface Span {
  start: number;
  end: number;
  /** The PII entity that matched here, written as the redaction marker. */
  entity: string;
}

type Part = TextPart<Span>;

const HAS_WHITESPACE = /\s/;
const HAS_LETTER = /[A-Za-z]/;

/**
 * The characters that carry on an identifier around a detected span. Narrower than the
 * whole-value rule in {@link isIdentifierShapedValue}: a dot or colon ends the token here, so
 * sentence punctuation and `"phone":"+1..."` in minified JSON can't pull in a number.
 */
const IDENTIFIER_TOKEN_CHAR = /[A-Za-z0-9_-]/;

/**
 * Whether a match sits inside a longer identifier: the identifier characters around it reach
 * past the match and carry a letter, as `20260812-09` does in `hosted-eu-20260812-09`. A
 * match holding whitespace (`+31 6 12345678`) covers more than one token, so never inside one.
 */
function insideIdentifierToken(text: string, span: Span): boolean {
  const matchedText = text.slice(span.start, span.end);
  if (HAS_WHITESPACE.test(matchedText)) return false;
  const floor = Math.max(0, span.start - MAX_IDENTIFIER_LENGTH);
  let start = span.start;
  while (start > floor && IDENTIFIER_TOKEN_CHAR.test(text[start - 1]!)) start--;
  const ceiling = Math.min(text.length, span.end + MAX_IDENTIFIER_LENGTH);
  let end = span.end;
  while (end < ceiling && IDENTIFIER_TOKEN_CHAR.test(text[end]!)) end++;
  if (start === span.start && end === span.end) return false;
  return HAS_LETTER.test(text.slice(start, end));
}

function hasContextWord(
  text: string,
  span: Pick<Span, "start" | "end">,
  words: readonly string[],
): boolean {
  const before = text.slice(Math.max(0, span.start - CONTEXT_WINDOW), span.start);
  const after = text.slice(span.end, span.end + CONTEXT_WINDOW);
  const window = (before + " " + after).toLowerCase();
  return words.some((word) => window.includes(word));
}

export interface PiiRedactionResult {
  text: string;
  redactedCount: number;
}

/**
 * Whether a detected span is vetoed by a do-not-redact exception: a compiled regex matches
 * its ENTIRE matched text. Full-match only, so an exception for a known-safe prefix can't
 * carve a hole out of a longer identifier it happens to start. Callers pre-anchor patterns.
 */
export function matchesPiiException(
  matchedText: string,
  exceptPatterns: readonly RegExp[],
): boolean {
  return exceptPatterns.some((pattern) => pattern.test(matchedText));
}

/**
 * Compiles policy exception patterns for the redaction passes, anchoring each one to cover a
 * detected span's whole matched text. Invalid patterns are skipped defensively — the service
 * layer rejects them at save time, so a failure here means stale config, not a crash to risk.
 */
export function compilePiiExceptPatterns(patterns: readonly string[]): RegExp[] {
  const compiled: RegExp[] = [];
  for (const pattern of patterns) {
    const anchored = findAnchoredPattern(pattern);
    if (anchored) compiled.push(anchored);
  }
  return compiled;
}

/**
 * One exception pattern, anchored, or undefined when it does not compile — the
 * service layer rejects those at save time, so an uncompilable one here is
 * stale config and is skipped rather than allowed to break ingestion.
 */
function findAnchoredPattern(pattern: string): RegExp | undefined {
  try {
    return new RegExp(`^(?:${pattern})$`);
  } catch {
    return void 0;
  }
}

/** A [start, end) character range an exception has vetoed from masking. */
export interface ProtectedRange {
  start: number;
  end: number;
}

/**
 * Subtracts `protectedRanges` from one [start, end) interval, returning the sub-intervals
 * that remain maskable. Detected spans can overlap an exception-vetoed span (DLP and native
 * recognizers both find overlapping digit runs); masking must never eat into vetoed text.
 */
export function subtractProtectedRanges(
  span: { start: number; end: number },
  protectedRanges: readonly ProtectedRange[],
): { start: number; end: number }[] {
  const overlapping = protectedRanges
    .filter((range) => range.start < span.end && range.end > span.start)
    .toSorted((a, b) => a.start - b.start);
  if (overlapping.length === 0) return [{ start: span.start, end: span.end }];

  const result: { start: number; end: number }[] = [];
  let cursor = span.start;
  for (const range of overlapping) {
    if (range.start > cursor) {
      result.push({ start: cursor, end: Math.min(range.start, span.end) });
    }
    cursor = Math.max(cursor, range.end);
    if (cursor >= span.end) break;
  }
  if (cursor < span.end) result.push({ start: cursor, end: span.end });
  return result;
}

/**
 * Whether a raw recognizer match survives its own recognizer's rules: the checksum/format
 * validator (if any) and the nearby-context-word requirement (if any). Does not apply the
 * exception veto, shared across recognizer types — see `excepted` in `collectCandidateSpans`.
 */
function isValidRecognizerMatch({
  recognizer,
  raw,
  span,
  text,
}: {
  recognizer: Recognizer;
  raw: string;
  span: Span;
  text: string;
}): boolean {
  if (recognizer.validate && !recognizer.validate(raw)) return false;
  if (recognizer.contextRequired && !hasContextWord(text, span, recognizer.contextWords ?? [])) {
    return false;
  }
  return true;
}

/**
 * One regex match reduced to a kept span, or null when the validator, context gate, or
 * exception veto rules it out. Split out of `collectRecognizerSpans` so its loop body is a
 * single call, not three nested conditionals per match.
 */
function recognizedSpanFor({
  recognizer,
  match,
  text,
  excepted,
  allowed,
  isIdentifierShaped,
}: {
  recognizer: Recognizer;
  match: RecognizerMatch;
  text: string;
  excepted: (span: Span) => boolean;
  allowed: ReadonlySet<string> | null;
  isIdentifierShaped: boolean;
}): Span | null {
  const { raw, index: start } = match;
  const entity = match.entity ?? recognizer.entity;
  if (allowed && !allowed.has(entity)) return null;
  if (isIdentifierShaped && !(match.isSelfProving ?? recognizer.isSelfProving)) return null;
  const span: Span = {
    start,
    end: start + raw.length,
    entity,
  };
  if (!isValidRecognizerMatch({ recognizer, raw, span, text })) return null;
  if (excepted(span)) return null;
  return span;
}

/**
 * Whether one recognizer runs in this pass: the custom level can narrow the set through
 * `allowed`, and on an identifier-shaped value only self-proving recognizers run — the value
 * is a token a customer sends as a reference, so a shape alone isn't evidence of personal data.
 */
function recognizerRuns({
  recognizer,
  allowed,
  isIdentifierShaped,
  text,
  lowerCased,
}: {
  recognizer: Recognizer;
  allowed: ReadonlySet<string> | null;
  isIdentifierShaped: boolean;
  text: string;
  lowerCased: () => string;
}): boolean {
  const entities = recognizer.entities ?? [recognizer.entity];
  if (allowed && !entities.some((entity) => allowed.has(entity))) return false;
  // A pattern that cannot match without a literal is skipped on text that
  // does not contain it. This only ever removes a scan that would have found
  // nothing, so it cannot change which spans are redacted — provided the
  // literal really is required, which is what `requiresSubstring` documents
  // and its tests hold to.
  if (recognizer.requiresSubstring !== undefined && !text.includes(recognizer.requiresSubstring)) {
    return false;
  }
  if (recognizer.contextRequired && !mayHoldContextWord(recognizer, lowerCased())) return false;
  return !isIdentifierShaped || recognizer.isSelfProving === true || !!recognizer.entities;
}

/**
 * Whether the text could put one of the recognizer's context words beside a match: every word of
 * some context phrase occurs in it. A context window joins text only at spaces, so when this is
 * false no match can pass the context gate, and skipping the sweep changes nothing.
 */
function mayHoldContextWord(recognizer: Recognizer, lowerCased: string): boolean {
  return contextPhraseWordsOf(recognizer).some((words) =>
    words.every((word) => lowerCased.includes(word)),
  );
}

const CONTEXT_PHRASE_WORDS = new Map<Recognizer, readonly (readonly string[])[]>();

/** Each context phrase of a recognizer split into its words, split once per recognizer. */
function contextPhraseWordsOf(recognizer: Recognizer): readonly (readonly string[])[] {
  let words = CONTEXT_PHRASE_WORDS.get(recognizer);
  if (words === undefined) {
    words = (recognizer.contextWords ?? []).map((phrase) => phrase.split(" "));
    CONTEXT_PHRASE_WORDS.set(recognizer, words);
  }
  return words;
}

function matchesOf({
  recognizer,
  part,
  allowed,
}: {
  recognizer: Recognizer;
  part: Part;
  allowed: ReadonlySet<string> | null;
}): readonly RecognizerMatch[] {
  if (recognizer.scan) return recognizer.scan({ part, allowed });
  return part.matchesOf(recognizer.regex).map(({ 0: raw, index }) => ({ raw, index }));
}

/**
 * Regex/checksum recognizer pass: every `RECOGNIZERS` entry `recognizerRuns` keeps, reduced
 * match-by-match via `recognizedSpanFor`. Split out of `collectCandidateSpans` so each pass
 * stays independently under the cognitive-complexity budget.
 */
function collectRecognizerSpans({
  part,
  allowed,
  excepted,
  isIdentifierShaped,
}: {
  part: Part;
  allowed: ReadonlySet<string> | null;
  excepted: (span: Span) => boolean;
  isIdentifierShaped: boolean;
}): Span[] {
  const { text } = part;
  const spans: Span[] = [];
  let lower: string | undefined;
  const lowerCased = (): string => (lower ??= text.toLowerCase());
  for (const recognizer of RECOGNIZERS) {
    if (!recognizerRuns({ recognizer, allowed, isIdentifierShaped, text, lowerCased })) {
      continue;
    }
    for (const match of matchesOf({ recognizer, part, allowed })) {
      const span = recognizedSpanFor({
        recognizer,
        match,
        text,
        excepted,
        allowed,
        isIdentifierShaped,
      });
      if (span) spans.push(span);
    }
  }
  return spans;
}

/**
 * Phone-number pass via libphonenumber-js, kept separate from
 * `collectRecognizerSpans` (different match shape). By far the most expensive
 * check here, so `ENOUGH_DIGITS_FOR_A_NUMBER` gates it before it ever runs.
 */

/**
 * Floor is 6, one below libphonenumber's shortest example number (7 digits);
 * up to 4 separators still count as one digit window (a superset of the
 * library's own allowance), so the gate only ever errs toward running the check.
 */
const ENOUGH_DIGITS_FOR_A_NUMBER = /\d(?:[^0-9A-Za-z]{0,4}\d){5}/;

/**
 * Regions tried for national-format numbers, which the US pass misreads. Europe first, then
 * the large English and Portuguese markets; order only decides which region claims a span.
 * `trunkZero`: the region writes every national number with a leading `0`.
 */
interface NationalRegion {
  region: CountryCode;
  trunkZero: boolean;
}

const NATIONAL_FORMAT_REGIONS: readonly NationalRegion[] = [
  { region: "GB", trunkZero: true },
  { region: "NL", trunkZero: true },
  { region: "DE", trunkZero: true },
  { region: "FR", trunkZero: true },
  { region: "BE", trunkZero: true },
  { region: "IE", trunkZero: true },
  { region: "AT", trunkZero: true },
  { region: "CH", trunkZero: true },
  { region: "AU", trunkZero: true },
  { region: "ES", trunkZero: false },
  { region: "PT", trunkZero: false },
  { region: "IT", trunkZero: false },
  { region: "IN", trunkZero: false },
  { region: "BR", trunkZero: false },
];

const TRUNK_ZERO_REGIONS = NATIONAL_FORMAT_REGIONS.filter(({ trunkZero }) => trunkZero);
const NO_TRUNK_REGIONS = NATIONAL_FORMAT_REGIONS.filter(({ trunkZero }) => !trunkZero);

/**
 * A digit run with phone separators, at most 26 characters. It never starts glued to a word,
 * `+` or `#`, inside a dotted, dashed or timed number (`2026-09-30`, `12:34:05`) or after a
 * path or id separator (`v/012`, `ab-012`).
 */
const NATIONAL_CANDIDATE = /(?<![\w+#]|\d[-./:,]|[A-Za-z_][-/])\(?\d[\d ()./-]{5,24}\d/g;
const TRUNK_ZERO_GROUP = /(?:^|[^\d.,])0[1-9]/;
const LEADS_WITH_TRUNK_ZERO = /^\(?0[1-9]/;
const LEADS_WITH_AREA_CODE = /^(?:\(?0[1-9]|\(\d{1,5}\))/;
const SPACED_GROUPS = /\d[ ()/-]+\d/;
const DOT = /\./g;
const CONTAINS_DATE = /\d{1,2}([./-])\d{1,2}\1\d{4}|\d{4}([./-])\d{1,2}\2\d{1,2}/;
const NATIONAL_DIGIT_FLOOR = 7;
/** The shortest mobile in the regions without a trunk zero (nine digits, ES and PT). */
const SHORTEST_NO_TRUNK_MOBILE = 9;
const LONGEST_UNGROUPED_NUMBER = 12;
const MOBILE_TYPES: ReadonlySet<string> = new Set(["MOBILE", "FIXED_LINE_OR_MOBILE"]);
/** Shapes trace text holds that parse as numbers: a code ending `-7`, a decimal, a column gap. */
const NOT_A_PHONE_SHAPE = /\D\d$| {3,}|\. |^[^.]*\.\d{1,2}$|^0\d{3}\.\d{3}\.\d{3}$|^\d{5}-\d{3}$/;
/** A word that says a phone number follows, in the major languages, or `T:` / `M:` right before. */
const PHONE_CUE =
  /(?:\b(?:tel|phone|fone|mobile?|mobiel|m[oó]vil|celular|cell|cellulare|whats ?app|telefo(?:on|n|no|ne)|t[eé]l[eé]phone|telem[oó]vel|handy|gsm|portable|fax|sms|call|ring|bel(?:len)?|ligue|llam[ae]|chiama|anruf\w*|appel\w*)|(?:^|[^A-Za-z])[MT]\s?[.:])/i;
const PHONE_CUE_WINDOW = 40;
/** A country code with or without check digits and a bank code: a grouped IBAN or a VAT number. */
const IBAN_OR_VAT_PREFIX = /\b[A-Z]{2}(?:\d{2} ?(?:[A-Z0-9]{4} ?){0,2})? ?$/;
const GLUED_AFTER = /^(?:[A-Za-z0-9]|[.,]\d)/;

/** Digit groups split by spaces, dashes, slashes or brackets, or by two dots or more. */
function isGrouped(raw: string): boolean {
  return SPACED_GROUPS.test(raw) || (raw.match(DOT)?.length ?? 0) >= 2;
}

/** Whether a raw match can be a national-format number at all, whatever its type. */
function isNationalShape(raw: string): boolean {
  if (raw.includes("+") || raw.startsWith("00")) return false;
  if (CONTAINS_DATE.test(raw) || NOT_A_PHONE_SHAPE.test(raw)) return false;
  return isGrouped(raw) || !hasDigitCount(raw, LONGEST_UNGROUPED_NUMBER + 1);
}

/**
 * Whether a number parsed in `trunkZero`'s region is written the way that region writes
 * phones: a trunk-zero region needs its leading `0`; elsewhere a mobile needs an area code in
 * front, or digit groups and a phone word nearby; a landline needs an area code and groups.
 */
function isNationalFormatPhone({
  raw,
  type,
  trunkZero,
  cued,
}: {
  raw: string;
  type: string | undefined;
  trunkZero: boolean;
  cued: () => boolean;
}): boolean {
  if (!isNationalShape(raw)) return false;
  if (trunkZero && !LEADS_WITH_TRUNK_ZERO.test(raw)) return false;
  const leadsWithAreaCode = LEADS_WITH_AREA_CODE.test(raw);
  if (type !== undefined && MOBILE_TYPES.has(type)) {
    return leadsWithAreaCode || (isGrouped(raw) && cued());
  }
  return type === "FIXED_LINE" && leadsWithAreaCode && isGrouped(raw);
}

/** Whether a phone word sits in the few characters before `start`. */
function hasPhoneCue(text: string, start: number): boolean {
  return PHONE_CUE.test(text.slice(Math.max(0, start - PHONE_CUE_WINDOW), start));
}

/**
 * Whether the text around a national-format match shows it is part of something else: glued
 * to a letter, a digit or a decimal after it, or the digits of a grouped IBAN or a VAT number.
 */
function isPartOfLongerValue(text: string, span: Span): boolean {
  if (GLUED_AFTER.test(text.slice(span.end, span.end + 2))) return true;
  return IBAN_OR_VAT_PREFIX.test(text.slice(Math.max(0, span.start - 12), span.start));
}

/** Counts digits in `candidate`, stopping as soon as it reaches `floor`. */
function hasDigitCount(candidate: string, floor: number): boolean {
  let digits = 0;
  for (let i = 0; i < candidate.length && digits < floor; i++) {
    const code = candidate.charCodeAt(i);
    if (code >= 48 && code <= 57) digits++;
  }
  return digits >= floor;
}

/**
 * The regions worth parsing one window in. A number a trunk-zero region accepts starts with
 * `0`, and one the others accept is grouped or bracketed, so a window holding neither shape
 * gets no regions and never reaches the parser.
 */
function regionsForCandidate({
  candidate,
  cued,
}: {
  candidate: string;
  cued: () => boolean;
}): readonly NationalRegion[] {
  if (CONTAINS_DATE.test(candidate)) return [];
  const trunkGroup = TRUNK_ZERO_GROUP.test(candidate);
  const groupedOrBracketed =
    hasDigitCount(candidate, SHORTEST_NO_TRUNK_MOBILE) &&
    (candidate.includes("(") || (isGrouped(candidate) && (trunkGroup || cued())));
  if (trunkGroup && groupedOrBracketed) return NATIONAL_FORMAT_REGIONS;
  if (trunkGroup) return TRUNK_ZERO_REGIONS;
  if (groupedOrBracketed) return NO_TRUNK_REGIONS;
  return [];
}

/**
 * The national-format numbers one candidate window holds, as spans of `text`. Regions are
 * tried in order until one claims the whole window, so a number costs a few parses at most.
 */
function nationalSpansInCandidate({
  text,
  candidate,
  offset,
  phones,
}: {
  text: string;
  candidate: string;
  offset: number;
  phones: PhoneSearch;
}): Span[] {
  const spans: Span[] = [];
  const cued = () => hasPhoneCue(text, offset);
  for (const { region, trunkZero } of regionsForCandidate({ candidate, cued })) {
    for (const phone of phones.inRegion({ text: candidate, region })) {
      const raw = candidate.slice(phone.startsAt, phone.endsAt);
      const type = phone.number.getType();
      if (!isNationalFormatPhone({ raw, type, trunkZero, cued })) continue;
      const span: Span = {
        start: offset + phone.startsAt,
        end: offset + phone.endsAt,
        entity: "PHONE_NUMBER",
      };
      if (isPartOfLongerValue(text, span) || insideIdentifierToken(text, span)) continue;
      spans.push(span);
    }
    if (spans.some((span) => span.start === offset && span.end === offset + candidate.length)) {
      break;
    }
  }
  return spans;
}

/**
 * The parts of the window [start, end) that no span in `found` covers, scanning `found`
 * from `from` (spans in order). A window the US pass claimed in part keeps its remainder.
 */
function uncoveredParts({
  start,
  end,
  found,
  from,
}: {
  start: number;
  end: number;
  found: readonly Span[];
  from: number;
}): { start: number; end: number }[] {
  const parts: { start: number; end: number }[] = [];
  let cursor = start;
  for (let i = from; i < found.length && found[i]!.start < end; i++) {
    if (found[i]!.start > cursor) parts.push({ start: cursor, end: found[i]!.start });
    cursor = Math.max(cursor, found[i]!.end);
  }
  if (cursor < end) parts.push({ start: cursor, end });
  return parts;
}

/** One uncovered part of a candidate window, parsed when it holds enough digits. */
function collectNationalSpansInPart({
  text,
  part,
  excepted,
  spans,
  phones,
}: {
  text: string;
  part: { start: number; end: number };
  excepted: (span: Span) => boolean;
  spans: Span[];
  phones: PhoneSearch;
}): void {
  const candidate = text.slice(part.start, part.end);
  if (!hasDigitCount(candidate, NATIONAL_DIGIT_FLOOR)) return;
  for (const span of nationalSpansInCandidate({
    text,
    candidate,
    offset: part.start,
    phones,
  })) {
    if (!excepted(span)) spans.push(span);
  }
}

/**
 * National-format pass over the digit windows, minus what the US pass already found
 * (`found`, in order), each part parsed only in the regions {@link regionsForCandidate} keeps.
 */
function collectNationalFormatPhoneSpans({
  part,
  excepted,
  found,
  spans,
  phones,
}: {
  part: Part;
  excepted: (span: Span) => boolean;
  found: readonly Span[];
  spans: Span[];
  phones: PhoneSearch;
}): void {
  let next = 0;
  for (const { 0: candidate, index: start } of part.matchesOf(NATIONAL_CANDIDATE)) {
    const end = start + candidate.length;
    while (next < found.length && found[next]!.end <= start) next++;
    for (const uncovered of uncoveredParts({ start, end, found, from: next })) {
      collectNationalSpansInPart({ text: part.text, part: uncovered, excepted, spans, phones });
    }
  }
}

/** A number in a table: after a line break or a digit and a tab, before the next. */
const NUMBER_CELL = /(?<=[\r\n]|[\d\]]\t)[\d+ .()-]+(?=[\r\n]|\t[\d+[])/g;

/**
 * The text with every part between backslashes, and every cell of a table, that is too short of
 * digits for a number blanked: no number runs over them, and the phone library is slow.
 */
function withoutPhonelessParts(text: string): string {
  const blanked = (part: string): string =>
    ENOUGH_DIGITS_FOR_A_NUMBER.test(part) ? part : " ".repeat(part.length);
  const written = text.includes("\\") ? text.replace(/[^\\]+/g, blanked) : text;
  return written.replace(NUMBER_CELL, blanked);
}

/** How far past a part a digit window that starts in it may reach, and more. */
const PAST_WINDOW = 64;

/**
 * International numbers (`+31 ...`, `011 ...`) and US numbers written without a country code. They
 * are read a little past the part: a digit window over its end leaves out what they cover.
 */
function collectInternationalOrUsPhoneSpans({
  part,
  excepted,
  spans,
  phones,
}: {
  part: Part;
  excepted: (span: Span) => boolean;
  spans: Span[];
  phones: PhoneSearch;
}): void {
  const { text, until } = part;
  const { found, readTo } = phones.inText(withoutPhonelessParts(text), {
    from: part.startOf("PHONE_NUMBER"),
    until: until + PAST_WINDOW,
  });
  part.readTo("PHONE_NUMBER", readTo);
  for (const { startsAt: start, endsAt: end } of found) {
    const span: Span = { start, end, entity: "PHONE_NUMBER" };
    if (insideIdentifierToken(text, span)) continue;
    if (excepted(span)) continue;
    spans.push(span);
  }
}

function collectPhoneSpans({
  part,
  allowed,
  excepted,
  isIdentifierShaped,
  phones,
}: {
  part: Part;
  phones: PhoneSearch;
  allowed: ReadonlySet<string> | null;
  excepted: (span: Span) => boolean;
  isIdentifierShaped: boolean;
}): Span[] {
  if (isIdentifierShaped) return [];
  if (allowed && !allowed.has("PHONE_NUMBER")) return [];
  if (!ENOUGH_DIGITS_FOR_A_NUMBER.test(part.text)) return [];
  const { progress } = part;
  const spans: Span[] = [];
  try {
    collectInternationalOrUsPhoneSpans({ part, excepted, spans, phones });
    const found = [...part.within(progress.phones), ...spans];
    progress.phones = part.inWhole(found.filter(({ end }) => end > part.until));
    collectNationalFormatPhoneSpans({ part, excepted, found, spans, phones });
  } catch {
    // Defensive: never let phone parsing break ingestion. Whatever the
    // detector produced before it gave up is still a real answer.
    return spans;
  }
  return spans;
}

/**
 * Collects every candidate PII span in `part`: the regex/checksum recognizers (respecting
 * `allowed`) plus the phone detector, each run through its validator/context gate and the
 * exception veto. Vetoed spans are appended to `protectedRanges` as a side effect.
 */
function collectCandidateSpans({
  part,
  allowed,
  exceptPatterns,
  protectedRanges,
  isIdentifierShaped,
  phones,
}: {
  part: Part;
  allowed: ReadonlySet<string> | null;
  exceptPatterns: readonly RegExp[] | undefined;
  protectedRanges: ProtectedRange[];
  isIdentifierShaped: boolean;
  phones: PhoneSearch;
}): Span[] {
  const excepted = (span: Span): boolean => {
    const veto =
      !!exceptPatterns &&
      exceptPatterns.length > 0 &&
      matchesPiiException(part.slice(span), exceptPatterns);
    if (veto) protectedRanges.push({ start: span.start, end: span.end });
    return veto;
  };

  return [
    ...collectRecognizerSpans({ part, allowed, excepted, isIdentifierShaped }),
    ...collectPhoneSpans({ part, allowed, excepted, isIdentifierShaped, phones }),
  ];
}

/** A second number of a list, which the phone library reads as an extension of the first. */
const NEXT_IN_LIST = /\s*[,;]\s*\d+$/;
/** The start of a number with a tab or a line break after it, where the phone library stops. */
const COUNTRY_CODE_BEFORE = /\+\d[\d\s]{0,6}$/;
/** Fewest digits of a phone number with its area code. */
const FEWEST_PHONE_DIGITS = 9;
/** Digit groups from the start of a text on, no more than a phone number holds. */
const PHONE_GROUPS = /^\+?[\d ().-]{0,24}\d(?![\dA-Za-z])/;

/**
 * A phone number in decoded text with its country code and without the number after it. A short
 * one with more digits right after it is read again by itself: what stands before a number can
 * make the library stop early.
 */
function wholePhone({
  view,
  span,
  phones,
}: {
  view: string;
  span: Span;
  phones: PhoneSearch;
}): Span {
  if (span.entity !== "PHONE_NUMBER") return span;
  const code = COUNTRY_CODE_BEFORE.exec(view.slice(Math.max(0, span.start - 8), span.start));
  const next = NEXT_IN_LIST.exec(view.slice(span.start, span.end));
  const start = span.start - (code?.[0].length ?? 0);
  const end = span.end - (next?.[0].length ?? 0);
  const digits = view.slice(span.start, end).replaceAll(/\D/g, "").length;
  if (digits >= FEWEST_PHONE_DIGITS || !/^ \d/.test(view.slice(end, end + 2))) {
    return { ...span, start, end };
  }
  const groups = PHONE_GROUPS.exec(view.slice(span.start, span.start + 32))?.[0] ?? "";
  const options = { allowed: null, excepted: () => false, isIdentifierShaped: false, phones };
  const part: Part = new TextPart({ text: groups });
  const whole = collectPhoneSpans({ part, ...options }).find((phone) => phone.start === 0);
  return { ...span, start, end: Math.max(end, span.start + (whole?.end ?? 0)) };
}

/** A card or an IBAN in groups that a tab, a line break or a hyphen may split. */
const CARD_IN_GROUPS = /\b(?=(\d{4}(\r\n|[\s-])(?:\d{4}\2\d{4}\2\d{4}|\d{6}\2\d{5})(?!\d)))\d/g;
const IBAN_IN_GROUPS =
  /\b[A-Z]{2}\d{2}(?:(?:\r\n|[\s-])?[A-Z0-9]{4}){2,7}(?:(?:\r\n|[\s-])?[A-Z0-9]{1,3})?(?![A-Z0-9])/g;
const LAST_GROUP = /[\s-]+[A-Z0-9]*$/;

/** How long the IBANs of each country are, from the SWIFT registry. */
const IBAN_LENGTHS: ReadonlyMap<string, number> = new Map(
  (
    "NO15 BE16 DK18 FI18 FK18 FO18 GL18 NL18 SD18 MK19 SI19 AT20 BA20 EE20 KZ20 LT20 LU20 MN20 XK20 " +
    "CH21 HR21 LI21 LV21 BG22 BH22 CR22 DE22 GB22 GE22 IE22 ME22 RS22 VA22 AE23 GI23 IL23 IQ23 " +
    "OM23 SO23 TL23 AD24 CZ24 ES24 MD24 PK24 RO24 SA24 SE24 SK24 TN24 VG24 LY25 PT25 ST25 IS26 " +
    "TR26 BI27 DJ27 FR27 GR27 IT27 MC27 MR27 SM27 AL28 AZ28 BY28 CY28 DO28 GT28 HN28 HU28 LB28 " +
    "NI28 PL28 SV28 BR29 EG29 PS29 QA29 UA29 YE30 JO30 KW30 MU30 MT31 SC31 LC32 RU33"
  )
    .split(" ")
    .map((entry) => [entry.slice(0, 2), Number(entry.slice(2))]),
);

/** Whether an IBAN's country has them, and at this length. */
export function isRegisteredIban(raw: string): boolean {
  const compact = raw.replaceAll(/[\s-]/g, "");
  return IBAN_LENGTHS.get(compact.slice(0, 2)) === compact.length;
}

/**
 * The cards and IBANs written in groups, which their check digits prove. Four groups inside an
 * IBAN of a country that has them are no card, though they pass the card check.
 */
function valuesInGroups(part: Part): Span[] {
  const { progress } = part;
  const found = ibansInGroups(part);
  const registered = found.filter((span) => isRegisteredIban(part.slice(span)));
  const ibans = [...part.within(progress.ibans), ...registered];
  progress.ibans = part.inWhole(ibans.filter(({ end }) => end > part.until));
  const cards: Span[] = [];
  let next = 0;
  for (const { 1: raw, index: start } of part.matchesOf(CARD_IN_GROUPS)) {
    if (raw === undefined || !creditCardValid(raw)) continue;
    const end = start + raw.length;
    while (next < ibans.length && ibans[next]!.end < end) next++;
    if (next < ibans.length && ibans[next]!.start <= start) continue;
    cards.push({ start, end, entity: "CREDIT_CARD" });
  }
  return [...cards, ...found];
}

function ibansInGroups(part: Part): Span[] {
  const spans: Span[] = [];
  for (const { 0: match, index: start } of part.matchesOf(IBAN_IN_GROUPS)) {
    let raw = match;
    while (raw.length > 0 && !ibanValid(raw.replaceAll("-", ""))) {
      raw = LAST_GROUP.test(raw) ? raw.replace(LAST_GROUP, "") : "";
    }
    if (raw.length > 0) spans.push({ start, end: start + raw.length, entity: "IBAN_CODE" });
  }
  return spans;
}

/** A credential whose last digits start a number that goes on after it, or the other way round. */
const DIGITS_AT_END = /[^\d\s+]\d{2,}$/;
const DIGITS_AT_START = /^\d+[^\d\s]/;
const GROUP_AFTER = /^[ ().-]{1,3}\d/;
/** The first digit of a short word after a number, which the phone library reads with it. */
const DIGIT_OF_NEXT_WORD = /(?<= )\d(?=\d?[A-Za-z]\w{1,8}\b)/g;
const GROUP_BEFORE = /\d[ ().-]{1,3}$/;

/**
 * The text before any mask, for the values a credential cuts in two. A bar parts the digits at
 * either end of a credential from its other characters where a number goes on beside it, and
 * lines no credential is on keep no digits, so the detectors skip them.
 */
function viewAroundCuts(view: string, cuts: readonly { start: number; end: number }[]): string {
  const parts: string[] = [];
  let from = 0;
  const bar = (index: number): void => {
    if (index < from) return;
    parts.push(view.slice(from, index), "|");
    from = index + 1;
  };
  for (const { start, end } of cuts) {
    const value = view.slice(start, end);
    const first = DIGITS_AT_START.exec(value);
    const last = DIGITS_AT_END.exec(value.slice(-24));
    const before = view.slice(Math.max(0, start - 4), start);
    if (first && GROUP_BEFORE.test(before)) bar(start + first[0].length - 1);
    if (last && GROUP_AFTER.test(view.slice(end, end + 4))) bar(end - last[0].length);
  }
  parts.push(view.slice(from));
  let next = 0;
  return parts.join("").replaceAll(/[^\r\n]+/g, (line, index: number) => {
    while (next < cuts.length && cuts[next]!.end <= index) next++;
    const isCut = next < cuts.length && cuts[next]!.start < index + line.length;
    return line.replaceAll(isCut ? DIGIT_OF_NEXT_WORD : /\d/g, "|");
  });
}

/** The ranges a span overlaps; they are in order and apart. */
function rangesOver<T extends ProtectedRange>(span: ProtectedRange, ranges: readonly T[]): T[] {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ranges[middle]!.end <= span.start) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (end < ranges.length && ranges[end]!.start < span.end) end++;
  return ranges.slice(low, end);
}

interface DetectorOptions {
  allowed: ReadonlySet<string> | null;
  exceptPatterns: readonly RegExp[];
  isIdentifierShaped: boolean;
  phones: PhoneSearch;
}

/** What also stands between the numbers of a table, so a value over it counts only when cut. */
const COLUMNS = /[\t\r\n]/;

/**
 * What only the decoded text before any mask shows: values a credential cuts, from their label
 * too, and cards and IBANs in groups. No address: it may be the end of a password.
 */
function valuesBeforeMasks({
  scan,
  slice,
  options,
}: {
  scan: ReadingScan<Span>;
  slice: Slice;
  options: DetectorOptions;
}): Span[] {
  const { allowed, exceptPatterns } = options;
  const { reading } = scan;
  const { range, cuts } = slice;
  const part = partOfReading({ scan, range, reach: CUT_REACH });
  const cutsInPart = part.within(cuts.map((cut) => rangeInView(reading, cut)));
  const isCut = (span: Span): boolean => rangesOver(span, cutsInPart).length > 0;
  const grouped = valuesInGroups(part).filter((span) => {
    const raw = part.slice(span);
    if (allowed && !allowed.has(span.entity)) return false;
    const spellings = [raw, raw.replaceAll(/\s+/g, " ")];
    if (spellings.some((value) => matchesPiiException(value, exceptPatterns))) return false;
    return !COLUMNS.test(raw) || isCut(span);
  });
  const text = cuts.length === 0 ? "" : viewAroundCuts(part.text, cutsInPart);
  const numbers = keptSpansOf({ part: part.withText(text), ...options, protectedRanges: [] })
    .filter(({ entity }) => entity !== "EMAIL_ADDRESS")
    .filter((span) => span.entity !== "PHONE_NUMBER" || isCut(span));
  return [
    ...part
      .inWhole(numbers)
      .map((span) => wholePhone({ view: reading.view, span, phones: options.phones })),
    ...part.inWhole(grouped),
  ].map((span) => ({ ...span, ...sourceRange(reading, span) }));
}

/** One part of the text as sent, and the credentials masked in it and around it. */
interface Slice {
  range: ProtectedRange;
  cuts: readonly ProtectedRange[];
}

/**
 * The text in slices. Each is read with `CUT_REACH` more on either side, so a value on a cut is
 * read whole with the words around it. The slice it starts in reports it, once.
 */
function* slicesOf({ text, edits, editsAsWritten }: TextScan): Generator<Slice> {
  const cuts = mergeRanges([...edits, ...editsAsWritten]);
  const { length } = text;
  const step = length <= MAX_SCAN_LENGTH ? length : SLICE_LENGTH;
  for (let start = 0; start < length; start += step) {
    const end = Math.min(length, start + step);
    const seen = { start: start - CUT_REACH, end: end + CUT_REACH };
    yield { range: { start, end }, cuts: rangesOver(seen, cuts) };
  }
}

/** What the detectors find, placed in the text as sent. */
type Findings = {
  spans: Span[];
  /** What the text as written shows, when it holds escapes. */
  matches: Span[];
  /** The values a credential cuts. */
  cut: Span[];
  excepted: ProtectedRange[];
};

/** What one reading of a slice shows with the credentials masked. */
function maskedSpansOf({
  scan,
  slice,
  options,
  excepted,
  isDecoded,
}: {
  scan: ReadingScan<Span>;
  slice: Slice;
  options: DetectorOptions;
  excepted: ProtectedRange[];
  /** Whether escapes were decoded, so that line breaks and tabs stand between numbers. */
  isDecoded: boolean;
}): Span[] {
  const { reading } = scan;
  const part = partOfReading({ scan, range: slice.range, reach: CUT_REACH });
  const protectedRanges: ProtectedRange[] = [];
  const kept = part.inWhole(keptSpansOf({ part, ...options, protectedRanges }));
  for (const range of part.inWhole(protectedRanges)) excepted.push(sourceRange(reading, range));
  const { view } = reading;
  return kept
    .map((span) => (isDecoded ? wholePhone({ view, span, phones: options.phones }) : span))
    .map((span) => ({ ...span, ...sourceRange(reading, span) }));
}

/** What every reading of the text shows, one step per slice of a long text. */
function* findingsIn({
  scan,
  options,
}: {
  scan: TextScan;
  options: Omit<DetectorOptions, "phones">;
}): ScanSteps<Findings> {
  const startOf = (reading: JsonReading): ReadingScan<Span> => ({
    reading,
    progress: new ScanProgress<Span>(),
  });
  const decoded = scan.decoded.map(startOf);
  const written = scan.written.map(startOf);
  const unmasked = written.length > 0 ? scan.unmasked.map(startOf) : [];
  const findings: Findings = { spans: [], matches: [], cut: [], excepted: [] };
  const { excepted } = findings;
  for (const slice of slicesOf(scan)) {
    yield* pauseIn(scan.text);
    const detectors: DetectorOptions = { ...options, phones: new PhoneSearch() };
    const input = { slice, options: detectors, excepted };
    for (const reading of decoded) {
      const isDecoded = written.length > 0;
      addAll(findings.spans, maskedSpansOf({ scan: reading, ...input, isDecoded }));
    }
    for (const reading of written) {
      addAll(findings.matches, maskedSpansOf({ scan: reading, ...input, isDecoded: false }));
    }
    for (const reading of unmasked) {
      addAll(findings.cut, valuesBeforeMasks({ scan: reading, slice, options: detectors }));
    }
  }
  return findings;
}

function addAll<T>(all: T[], more: readonly T[]): void {
  for (const each of more) all.push(each);
}

/**
 * The spans to mask in the text as sent. An exception found in one reading holds for the others,
 * so excepted text is kept in all of them.
 */
function* spansAsSent({
  scan,
  allowed,
  exceptPatterns = [],
  isIdentifierShaped,
}: {
  scan: TextScan;
  allowed: ReadonlySet<string> | null;
  exceptPatterns: readonly RegExp[] | undefined;
  isIdentifierShaped: boolean;
}): ScanSteps<Span[]> {
  const options = { allowed, exceptPatterns, isIdentifierShaped };
  const { spans, matches, cut, excepted } = yield* findingsIn({ scan, options });
  yield* pauseIn(scan.text);
  const kept = mergeRanges(excepted);
  addAll(
    spans,
    cut.filter((span) => rangesOver(span, kept).length === 0),
  );
  const found = [...scan.edits, ...spans, ...excepted];
  const all = [...spans, ...beyondDecoded({ asWritten: scan.asWritten, matches, found })];
  return mergeRanges(all).flatMap((span) =>
    subtractProtectedRanges(span, rangesOver(span, kept)).map((part) => ({
      ...part,
      entity: span.entity,
    })),
  );
}

/**
 * The candidate spans of a part that survive the AWS ARN carve-out, overlaps merged so the earlier
 * and longer span wins. Vetoed spans land in `protectedRanges`, as in `collectCandidateSpans`.
 */
function keptSpansOf({
  part,
  allowed,
  exceptPatterns,
  protectedRanges,
  isIdentifierShaped,
  phones,
}: {
  part: Part;
  allowed: ReadonlySet<string> | null;
  exceptPatterns: readonly RegExp[] | undefined;
  protectedRanges: ProtectedRange[];
  isIdentifierShaped: boolean;
  phones: PhoneSearch;
}): Span[] {
  const spans = collectCandidateSpans({
    part,
    allowed,
    exceptPatterns,
    protectedRanges,
    isIdentifierShaped,
    phones,
  });
  const arnRanges = findAwsArnRanges(part.text);
  const scannable = spans.filter(
    (span) => span.entity !== "IP_ADDRESS" || !isArnFieldMatch(span, arnRanges),
  );
  const { progress } = part;
  addAll(scannable, part.within(progress.pending));
  scannable.sort((a, b) => a.start - b.start || b.end - a.end);
  progress.pending = part.inWhole(scannable.filter(({ start }) => start >= part.until));
  const kept: Span[] = [];
  let lastEnd = part.startOf(keptSpansOf);
  for (const span of scannable) {
    if (span.start >= part.until) break;
    if (span.start >= lastEnd) {
      kept.push(span);
      lastEnd = span.end;
    }
  }
  part.readTo(keptSpansOf, lastEnd);
  return kept;
}

/** One identifier the native engine found: `[start, end)` in UTF-16 and its entity. */
export type EssentialPiiFinding = Readonly<{ start: number; end: number; entity: string }>;

/**
 * Where the native engine finds the given entities in free text (all of them when omitted),
 * without masking: for a caller that reports findings beside another detector's.
 */
export function findEssentialPii({
  text,
  entities,
}: {
  text: string;
  entities?: readonly string[];
}): EssentialPiiFinding[] {
  if (typeof text !== "string" || text.length === 0) return [];
  return inOneGo(spansFound({ text, entities }));
}

/** `findEssentialPii` for a server: a long text gives the event loop a turn between slices. */
export function findEssentialPiiInTurns(input: {
  text: string;
  entities?: readonly string[];
}): Promise<EssentialPiiFinding[]> {
  return inTurns(spansFound(input));
}

function spansFound({ text, entities }: { text: string; entities?: readonly string[] }) {
  return spansAsSent({
    scan: new TextScan(text),
    allowed: entities ? new Set(entities) : null,
    exceptPatterns: undefined,
    isIdentifierShaped: false,
  });
}

/**
 * Redacts essential PII in `text`, returning the replaced-span count. `isAttributeValue` and
 * `shouldTreatAsIdentifier` exempt a value that is (or is claimed to be) a single
 * identifier-shaped token from all but the self-proving recognizers; free text never qualifies.
 */
export function redactEssentialPiiInText({
  text,
  ...options
}: { text: string } & EssentialPiiOptions): PiiRedactionResult {
  if (typeof text !== "string" || text.length === 0) return { text, redactedCount: 0 };
  const scan = new TextScan(text);
  const redactedCount = inOneGo(maskEssentialPii({ scan, ...options }));
  return { text: scan.redacted(), redactedCount };
}

export interface EssentialPiiOptions {
  entities?: readonly string[];
  exceptPatterns?: readonly RegExp[];
  isAttributeValue?: boolean;
  shouldTreatAsIdentifier?: boolean;
}

/** `redactEssentialPiiInText` as the last pass of a scan; how many values it added. */
export function* maskEssentialPii({
  scan,
  entities,
  exceptPatterns,
  isAttributeValue = false,
  shouldTreatAsIdentifier = false,
}: { scan: TextScan } & EssentialPiiOptions): ScanSteps<number> {
  const { view } = scan;
  const spans = yield* spansAsSent({
    scan,
    allowed: entities ? new Set(entities) : null,
    exceptPatterns,
    isIdentifierShaped:
      isAttributeValue && (shouldTreatAsIdentifier || isIdentifierShapedValue(view)),
  });
  return scan.mask(
    spans.map(({ start, end, entity }) => ({ start, end, marker: formatPiiMarker(entity) })),
  );
}
