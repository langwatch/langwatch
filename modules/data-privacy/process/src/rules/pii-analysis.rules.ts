import {
  formatPiiMarker,
  normalizePresidioMarkers,
  PRESIDIO_STRICT_ENTITIES,
} from "@langwatch/redaction";
import {
  matchesPiiException,
  type ProtectedRange,
  subtractProtectedRanges,
} from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";
import { z } from "zod";

import type { GoogleDlpFinding } from "../channels/google-dlp.channel.ts";
import { isPythonSpace } from "./python-whitespace.rules.ts";

/** One text through an analysis service: its redacted form, or left as it was. */
export type PiiClearing = { kind: "redacted"; text: string } | { kind: "unchanged" };

/** The most of one text an analysis service reads at once; a longer text is read in windows. */
const PII_ANALYSIS_WINDOW_CHARACTERS = 250_000;

/** How far back from a window's end a cut is looked for. */
const PII_ANALYSIS_CUT_LOOKBACK = 1_000;

/**
 * Where a window may end, best first: what no name, address or number holds, the end of a clause,
 * a space, then any character an email address or a number does not hold.
 */
const PII_ANALYSIS_CUTS = [
  /[\n\r"{}[\]<>|;]/g,
  /[.,!?:]\s/g,
  /\s/g,
  /[^\p{L}\p{M}\p{N}\p{Cs}._%+@-]/gu,
];

/**
 * `text` as consecutive windows that join back to it, each ending at the last best cut of its last
 * 1,000 characters. With no better cut there than a space, a name or a number may still be split.
 */
export function analysisWindowsOf(text: string): string[] {
  const windows: string[] = [];
  let start = 0;
  while (text.length - start > PII_ANALYSIS_WINDOW_CHARACTERS) {
    const end = windowEndOf({ text, limit: start + PII_ANALYSIS_WINDOW_CHARACTERS });
    windows.push(text.slice(start, end));
    start = end;
  }
  windows.push(text.slice(start));
  return windows;
}

/** Where a window that may not pass `limit` ends: after the best cut of its last 1,000. */
export function windowEndOf({ text, limit }: { text: string; limit: number }): number {
  const from = limit - PII_ANALYSIS_CUT_LOOKBACK;
  const tail = text.slice(from, limit);
  for (const cut of PII_ANALYSIS_CUTS) {
    const last = [...tail.matchAll(cut)].at(-1);
    if (last) return from + last.index + last[0].length;
  }
  return isLowSurrogate(text, limit) ? limit - 1 : limit;
}

function isLowSurrogate(text: string, at: number): boolean {
  const code = text.charCodeAt(at);
  return code >= 0xdc00 && code <= 0xdfff;
}

/** The most characters one Presidio request carries, so it answers inside the gateway timeout. */
const PRESIDIO_REQUEST_CHARACTERS = 400_000;

/** A batch's text indexes as [start, end) groups of one Presidio request each, in order. */
export function presidioRequestsOf(texts: readonly string[]): { start: number; end: number }[] {
  const requests: { start: number; end: number }[] = [];
  let characters = 0;
  texts.forEach((text, index) => {
    const current = requests.at(-1);
    if (current && characters + text.length <= PRESIDIO_REQUEST_CHARACTERS) {
      current.end = index + 1;
      characters += text.length;
      return;
    }
    requests.push({ start: index, end: index + 1 });
    characters = text.length;
  });
  return requests;
}

const STRICT_GOOGLE_DLP_INFO_TYPES = [
  "FIRST_NAME",
  "LAST_NAME",
  "PERSON_NAME",
  "DATE_OF_BIRTH",
  "LOCATION",
  "STREET_ADDRESS",
  "PHONE_NUMBER",
  "EMAIL_ADDRESS",
  "CREDIT_CARD_NUMBER",
  "IBAN_CODE",
  "IP_ADDRESS",
  "PASSPORT",
  "VAT_NUMBER",
  "MEDICAL_RECORD_NUMBER",
];

const ESSENTIAL_GOOGLE_DLP_INFO_TYPES = [
  "PHONE_NUMBER",
  "EMAIL_ADDRESS",
  "CREDIT_CARD_NUMBER",
  "IBAN_CODE",
  "IP_ADDRESS",
  "PASSPORT",
  "VAT_NUMBER",
  "MEDICAL_RECORD_NUMBER",
];

const ESSENTIAL_PRESIDIO_ENTITIES = [
  "CREDIT_CARD",
  "CRYPTO",
  "EMAIL_ADDRESS",
  "IBAN_CODE",
  "IP_ADDRESS",
  "PHONE_NUMBER",
  "MEDICAL_LICENSE",
  "US_BANK_NUMBER",
  "US_DRIVER_LICENSE",
  "US_ITIN",
  "US_PASSPORT",
  "US_SSN",
  "UK_NHS",
  "SG_NRIC_FIN",
  "AU_ABN",
  "AU_ACN",
  "AU_TFN",
  "AU_MEDICARE",
  "IN_PAN",
  "IN_AADHAAR",
  "IN_VEHICLE_REGISTRATION",
  "IN_VOTER",
  "IN_PASSPORT",
];

export function googleDlpInfoTypesFor(level: PIIRedactionLevel): readonly string[] {
  return level === "ESSENTIAL" ? ESSENTIAL_GOOGLE_DLP_INFO_TYPES : STRICT_GOOGLE_DLP_INFO_TYPES;
}

/** The explicit override when given (a custom level's chosen identifiers), else the level's. */
export function presidioEntitiesFor(
  level: PIIRedactionLevel,
  entities?: readonly string[],
): readonly string[] {
  return (
    entities ?? (level === "ESSENTIAL" ? ESSENTIAL_PRESIDIO_ENTITIES : PRESIDIO_STRICT_ENTITIES)
  );
}

/** What the name/place model finds, and so what it misreads on a model id. */
export const NAME_AND_PLACE_ENTITIES: ReadonlySet<string> = new Set(["PERSON", "LOCATION"]);

/**
 * DLP's counterpart of {@link NAME_AND_PLACE_ENTITIES}. STREET_ADDRESS stays masked on purpose:
 * it needs a street-shaped value, so it does not misfire on a model id.
 */
const DLP_NAME_AND_PLACE_INFO_TYPES: ReadonlySet<string> = new Set([
  "FIRST_NAME",
  "LAST_NAME",
  "PERSON_NAME",
  "LOCATION",
]);

/** Presidio's findings as the analysis service serializes them in `raw_response.results`. */
export const presidioFindingsSchema = z.array(
  z.object({
    entity_type: z.string(),
    start: z.number().int(),
    end: z.number().int(),
    score: z.number(),
  }),
);

export type PresidioFinding = z.infer<typeof presidioFindingsSchema>[number];

/** A spared redaction: the new text, nothing left to redact, or findings that cannot be placed. */
type SparedRedaction =
  | { kind: "redacted"; text: string }
  | { kind: "unchanged" }
  | { kind: "unplaceable" };

/**
 * `text` redacted from Presidio's findings, leaving name and place findings out. Findings index
 * the text Presidio analysed (Python-stripped, JSON escapes unfolded, codepoints), so a text
 * either step would change is unplaceable and the caller keeps Presidio's own full redaction.
 */
export function redactSparingNamesAndPlaces({
  text,
  findings,
}: {
  text: string;
  findings: unknown;
}): SparedRedaction {
  return redactFromFindings({
    text,
    findings,
    isKept: (finding) => !NAME_AND_PLACE_ENTITIES.has(finding.entity_type),
  });
}

/** A first-person pronoun or its contraction: never a person's name, whatever the model says. */
const FIRST_PERSON_PRONOUN = /^i(?:['\u2019](?:m|ve|ll|d))?$/i;

/** Whether the span a PERSON finding covers is only a first-person pronoun or contraction. */
export function isPronounName(span: string): boolean {
  return FIRST_PERSON_PRONOUN.test(span.trim());
}

/**
 * The findings without a PERSON that is only "I", "I'm" or "I've": both detectors read a
 * capital "I" as a name now and then. `text` is the one the findings index, in code points.
 */
export function withoutPronounNames({
  text,
  findings,
}: {
  text: string;
  findings: readonly PresidioFinding[];
}): PresidioFinding[] {
  const codePoints = Array.from(text);
  return findings.filter(
    (finding) =>
      finding.entity_type !== "PERSON" ||
      !isPronounName(codePoints.slice(finding.start, finding.end).join("")),
  );
}

/** `text` redacted from the findings `isKept` keeps, under the rules of the sparing form. */
function redactFromFindings({
  text,
  findings,
  isKept,
}: {
  text: string;
  findings: unknown;
  isKept: (finding: PresidioFinding) => boolean;
}): SparedRedaction {
  const parsed = presidioFindingsSchema.safeParse(findings);
  if (!parsed.success) return { kind: "unplaceable" };
  const strippedByEither =
    text !== text.trim() || isPythonSpace(text[0]) || isPythonSpace(text.at(-1));
  if (strippedByEither || /[\\\uD800-\uDFFF]/.test(text)) return { kind: "unplaceable" };
  const kept = parsed.data.filter(isKept);
  // A retained finding that cannot be placed must not be dropped: the caller then keeps the
  // service's own full redaction rather than leaving that span readable.
  if (kept.some((f) => f.start < 0 || f.end > text.length || f.start >= f.end)) {
    return { kind: "unplaceable" };
  }
  if (kept.length === 0) return { kind: "unchanged" };

  let redacted = "";
  let cursor = 0;
  for (const { entity_type, start, end } of mergeOverlapping(kept)) {
    redacted += text.substring(cursor, start) + formatPiiMarker(entity_type);
    cursor = end;
  }
  return { kind: "redacted", text: redacted + text.substring(cursor) };
}

/** Overlapping findings merged into one span each, labelled by the higher-scoring finding. */
export function mergeOverlapping(findings: readonly PresidioFinding[]): PresidioFinding[] {
  const merged: PresidioFinding[] = [];
  for (const finding of findings.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (!last || finding.start >= last.end) {
      merged.push(finding);
      continue;
    }
    merged[merged.length - 1] = {
      ...(finding.score > last.score ? finding : last),
      start: last.start,
      end: Math.max(last.end, finding.end),
    };
  }
  return merged;
}

/** DLP counts codepoints; a text without surrogate pairs indexes the same either way. */
export function codepointToCodeUnitConverter(text: string): (cp: number) => number {
  if (!/[\uD800-\uDFFF]/.test(text)) return (cp) => cp;
  const offsets: number[] = [];
  let codeUnit = 0;
  for (const char of text) {
    offsets.push(codeUnit);
    codeUnit += char.length;
  }
  offsets.push(codeUnit);
  return (cp) => offsets[Math.max(0, Math.min(cp, offsets.length - 1))] ?? codeUnit;
}

/** The way back: a UTF-16 offset of `text` as the code points before it. */
export function codeUnitToCodepointConverter(text: string): (at: number) => number {
  if (!/[\uD800-\uDFFF]/.test(text)) return (at) => at;
  const before = new Uint32Array(text.length + 1);
  let codePoint = 0;
  let codeUnit = 0;
  for (const char of text) {
    before.fill(codePoint, codeUnit, codeUnit + char.length);
    codeUnit += char.length;
    codePoint++;
  }
  before[text.length] = codePoint;
  return (at) => before[Math.max(0, Math.min(at, text.length))] ?? codePoint;
}

/**
 * Masks every finding with "✳" (one code unit, so indices hold), except where a
 * finding's whole match is a policy exception: that range is protected from
 * every overlapping finding. Main's `maskDlpFindings`, unchanged.
 */
export function maskGoogleDlpFindings(input: {
  text: string;
  findings: readonly GoogleDlpFinding[];
  exceptions: readonly RegExp[];
  /** Leave name and place findings unmasked; they still protect an exception's range first. */
  spareNamesAndPlaces?: boolean;
}): { redacted: string; masked: number } {
  const toCodeUnit = codepointToCodeUnitConverter(input.text);
  const ranged = input.findings.map((finding) => ({
    finding,
    startIdx: toCodeUnit(finding.start),
    endIdx: toCodeUnit(finding.end),
  }));
  const protectedRanges: ProtectedRange[] = ranged.flatMap(({ finding, startIdx, endIdx }) => {
    const matched = finding.quote?.length ? finding.quote : input.text.substring(startIdx, endIdx);
    return matchesPiiException(matched, input.exceptions) ? [{ start: startIdx, end: endIdx }] : [];
  });

  let redacted = input.text;
  let masked = 0;
  for (const { finding, startIdx, endIdx } of ranged) {
    if (input.spareNamesAndPlaces && DLP_NAME_AND_PLACE_INFO_TYPES.has(finding.infoType ?? "")) {
      continue;
    }
    for (const part of subtractProtectedRanges({ start: startIdx, end: endIdx }, protectedRanges)) {
      redacted =
        redacted.substring(0, part.start) +
        "✳".repeat(part.end - part.start) +
        redacted.substring(part.end);
      masked++;
    }
  }
  return { redacted, masked };
}

/** The text redacted without its pronoun findings, or null when none was found or none places. */
function findRedactionWithoutPronouns({
  text,
  findings,
}: {
  text: string;
  findings: unknown;
}): PiiClearing | null {
  const found = presidioFindingsSchema.safeParse(findings);
  if (!found.success) return null;
  const names = withoutPronounNames({ text, findings: found.data });
  if (names.length === found.data.length) return null;
  const redacted = redactFromFindings({ text, findings: names, isKept: () => true });
  return redacted.kind === "unplaceable" ? null : redacted;
}

/**
 * How one analysed input was cleared from its answer. A flagged input whose findings cannot be
 * placed keeps the service's own full redaction rather than going unredacted.
 */
export function clearingOfAnswer({
  input,
  rawResponse,
  spareNamesAndPlaces,
}: {
  input: string;
  rawResponse: unknown;
  spareNamesAndPlaces: boolean;
}): PiiClearing {
  const response = typeof rawResponse === "object" && rawResponse !== null ? rawResponse : {};
  if (spareNamesAndPlaces) {
    const spared = redactSparingNamesAndPlaces({
      text: input,
      findings: "results" in response ? response.results : undefined,
    });
    if (spared.kind !== "unplaceable") return spared;
  }
  const unpronouned = findRedactionWithoutPronouns({
    text: input,
    findings: "results" in response ? response.results : undefined,
  });
  if (unpronouned) return unpronouned;
  const anonymized = "anonymized" in response ? response.anonymized : undefined;
  return typeof anonymized === "string" && anonymized
    ? { kind: "redacted", text: normalizePresidioMarkers(anonymized) }
    : { kind: "unchanged" };
}
