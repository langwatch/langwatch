import {
  formatPiiMarker,
  normalizePresidioMarkers,
  PRESIDIO_STRICT_ENTITIES,
} from "@langwatch/redaction";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";
import { z } from "zod";

import { isPythonSpace } from "./python-whitespace.rules.ts";

/** One text through the model: its redacted form, or left as it was. */
export type PiiClearing = { kind: "redacted"; text: string } | { kind: "unchanged" };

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

const ESSENTIAL_MODEL_ENTITIES = [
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

/** The explicit override when given (a custom level's chosen identifiers), else the level's. */
export function piiEntitiesFor(
  level: PIIRedactionLevel,
  entities?: readonly string[],
): readonly string[] {
  return entities ?? (level === "ESSENTIAL" ? ESSENTIAL_MODEL_ENTITIES : PRESIDIO_STRICT_ENTITIES);
}

/** What the name/place model finds, and so what it misreads on a model id. */
export const NAME_AND_PLACE_ENTITIES: ReadonlySet<string> = new Set(["PERSON", "LOCATION"]);

/** The model's findings as it serializes them in `raw_response.results`. */
export const piiFindingsSchema = z.array(
  z.object({
    entity_type: z.string(),
    start: z.number().int(),
    end: z.number().int(),
    score: z.number(),
  }),
);

export type PiiFinding = z.infer<typeof piiFindingsSchema>[number];

/** A spared redaction: the new text, nothing left to redact, or findings that cannot be placed. */
type SparedRedaction =
  | { kind: "redacted"; text: string }
  | { kind: "unchanged" }
  | { kind: "unplaceable" };

/**
 * `text` redacted from the model's findings, leaving name and place findings out. Findings index
 * the text the model analysed (Python-stripped, JSON escapes unfolded, codepoints), so a text
 * either step would change is unplaceable and the caller keeps the model's own full redaction.
 */
export function redactSparingNamesAndPlaces({
  text,
  findings,
}: {
  text: string;
  findings: unknown;
}): SparedRedaction {
  const parsed = piiFindingsSchema.safeParse(findings);
  if (!parsed.success) return { kind: "unplaceable" };
  const strippedByEither =
    text !== text.trim() || isPythonSpace(text[0]) || isPythonSpace(text.at(-1));
  if (strippedByEither || /[\\\uD800-\uDFFF]/.test(text)) return { kind: "unplaceable" };
  const kept = parsed.data
    .filter((finding) => !NAME_AND_PLACE_ENTITIES.has(finding.entity_type))
    .filter(
      (finding) => finding.start >= 0 && finding.end <= text.length && finding.start < finding.end,
    );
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
export function mergeOverlapping(findings: readonly PiiFinding[]): PiiFinding[] {
  const merged: PiiFinding[] = [];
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

/** The model counts code points; a text without surrogate pairs indexes the same either way. */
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
  const anonymized = "anonymized" in response ? response.anonymized : undefined;
  return typeof anonymized === "string" && anonymized
    ? { kind: "redacted", text: normalizePresidioMarkers(anonymized) }
    : { kind: "unchanged" };
}
