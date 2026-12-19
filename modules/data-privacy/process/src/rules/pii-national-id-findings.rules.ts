/**
 * National ID numbers an evaluator check finds on their check digits, beside the model's findings:
 * the same native recognizers Strict redaction runs as its floor.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type PiiModelFinding,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { aadhaarValid, cpfValid, findEssentialPii } from "@langwatch/redaction/pii";

import { codeUnitToCodepointConverter } from "./pii-analysis.rules.ts";
import { rebuiltModelMask } from "./pii-redaction-split.rules.ts";

/** The national IDs the native engine proves by check digit, which the model may not know. */
const NATIONAL_ID_ENTITIES: readonly string[] = ["IN_AADHAAR", "BR_CPF"];

/** Each national ID's check-digit test: a finding is reported only on proof, never on context. */
const CHECK_DIGIT_VALID: Readonly<Record<string, (raw: string) => boolean>> = {
  IN_AADHAAR: aadhaarValid,
  BR_CPF: cpfValid,
};

/** How much text one native scan reads, below the engine's own limit, and how far scans overlap. */
const SCAN_WINDOW = 200_000;
const SCAN_OVERLAP = 200;
/** How close to a cut window edge a match may not reach: its neighbour group may be cut off. */
const CUT_EDGE_MARGIN = 2;

/** A run of digit groups, each split from the next by one separator, as a number is written. */
const DIGIT_RUN = /\d+(?:[ .-]\d+)*/g;

/**
 * The native pass a span still gets when its project's policy could not be read: only the
 * national IDs, which need no policy, so they never wait on the analysis service alone.
 */
export function checkDigitFloorPolicy(): ResolvedDataPrivacy {
  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    pii: { level: "custom", entities: [...NATIONAL_ID_ENTITIES], exceptPatterns: [] },
    secrets: { enabled: false, customPatterns: [] },
  };
}

/** The national IDs a check asked for, its entity names given in any case. */
function requestedNationalIds(entities: readonly string[]): string[] {
  const requested = new Set(entities.map((name) => name.toUpperCase()));
  return NATIONAL_ID_ENTITIES.filter((entity) => requested.has(entity));
}

type FoundId = Readonly<{ start: number; end: number; entity: string; raw: string }>;

/** Whether a match reaches an edge where the window cut the text, so it may be part of more. */
function touchesCutEdge({
  start,
  end,
  from,
  windowLength,
  textLength,
}: {
  start: number;
  end: number;
  from: number;
  windowLength: number;
  textLength: number;
}): boolean {
  const cutBefore = from > 0 && start < CUT_EDGE_MARGIN;
  const cutAfter = from + windowLength < textLength && end > windowLength - CUT_EDGE_MARGIN;
  return cutBefore || cutAfter;
}

/**
 * Every check-digit-valid national ID in `text`, in UTF-16 offsets, scanned in overlapping
 * windows so a text past the native engine's scan limit is read to its end. A match at a cut
 * edge is left to the neighbouring window, which sees the whole number.
 */
function findNationalIds({ text, wanted }: { text: string; wanted: readonly string[] }): FoundId[] {
  const byStart = new Map<number, FoundId>();
  for (let from = 0; from < text.length; from += SCAN_WINDOW - SCAN_OVERLAP) {
    const window = text.slice(from, from + SCAN_WINDOW);
    for (const found of findEssentialPii({ text: window, entities: wanted })) {
      const raw = window.slice(found.start, found.end);
      if (!CHECK_DIGIT_VALID[found.entity]?.(raw)) continue;
      const edge = { from, windowLength: window.length, textLength: text.length };
      if (touchesCutEdge({ start: found.start, end: found.end, ...edge })) continue;
      const start = from + found.start;
      byStart.set(start, { start, end: start + raw.length, entity: found.entity, raw });
    }
    if (from + SCAN_WINDOW >= text.length) break;
  }
  return [...byStart.values()].toSorted((a, b) => a.start - b.start);
}

type Located = Readonly<{ found: FoundId; start: number; end: number }>;

/**
 * The located numbers no model finding overlaps, in one sweep: both lists sorted, the model's
 * findings let in by start as the numbers' ends grow, tracking the furthest end let in.
 */
function notOverlapping({
  located,
  findings,
}: {
  located: readonly Located[];
  findings: readonly PiiModelFinding[];
}): Located[] {
  const byStart = findings.toSorted((a, b) => a.start - b.start);
  let next = 0;
  let furthestEnd = -1;
  const kept: Located[] = [];
  for (const item of located.toSorted((a, b) => a.end - b.end)) {
    while (next < byStart.length && byStart[next]!.start < item.end) {
      furthestEnd = Math.max(furthestEnd, byStart[next]!.end);
      next++;
    }
    if (furthestEnd <= item.start) kept.push(item);
  }
  return kept.toSorted((a, b) => a.start - b.start);
}

/**
 * The model's answer with every requested, check-digit-valid national ID it missed added as a
 * finding of score 1, and masked in the anonymized text as the model masks its own.
 */
export function withNationalIdFindings({
  text,
  entities,
  findings,
  anonymized,
}: {
  text: string;
  entities: readonly string[];
  findings: readonly PiiModelFinding[];
  anonymized: string | undefined;
}): { findings: PiiModelFinding[]; anonymized: string | undefined } {
  const wanted = requestedNationalIds(entities);
  if (wanted.length === 0) return { findings: [...findings], anonymized };
  const toCodePoint = codeUnitToCodepointConverter(text);
  const located = findNationalIds({ text, wanted }).map((found) => ({
    found,
    start: toCodePoint(found.start),
    end: toCodePoint(found.end),
  }));
  const missed = notOverlapping({ located, findings });
  if (missed.length === 0) return { findings: [...findings], anonymized };
  const added = missed.map(({ found, start, end }) => ({
    entity_type: found.entity,
    score: 1,
    start,
    end,
  }));
  const merged = [...findings, ...added].toSorted((a, b) => a.start - b.start);
  return {
    findings: merged,
    anonymized:
      anonymized === undefined
        ? undefined
        : maskedAnswer({ text, anonymized, findings, merged, missed }),
  };
}

/**
 * The anonymized text with the added numbers masked. When the model's text is exactly the text
 * masked at its findings' offsets, it is rebuilt the same way with the added ones; otherwise each
 * whole written number that is one of them is masked, never digits inside a longer number.
 */
function maskedAnswer({
  text,
  anonymized,
  findings,
  merged,
  missed,
}: {
  text: string;
  anonymized: string;
  findings: readonly PiiModelFinding[];
  merged: readonly PiiModelFinding[];
  missed: readonly Located[];
}): string {
  const model = rebuiltModelMask({ text, findings });
  if (model.kind === "rebuilt" && model.masked === anonymized) {
    const all = rebuiltModelMask({ text, findings: merged });
    if (all.kind === "rebuilt") return all.masked;
  }
  const entityOf = new Map(missed.map(({ found }) => [found.raw, found.entity]));
  return anonymized.replace(DIGIT_RUN, (run) => {
    const entity = entityOf.get(run);
    return entity === undefined ? run : `<${entity}>`;
  });
}
