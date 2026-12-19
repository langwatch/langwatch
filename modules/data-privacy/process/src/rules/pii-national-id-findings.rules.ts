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

/** The national IDs the native engine proves by check digit, which the model may not know. */
export const NATIONAL_ID_ENTITIES: readonly string[] = ["IN_AADHAAR", "BR_CPF"];

/** Each national ID's check-digit test: a finding is reported only on proof, never on context. */
const CHECK_DIGIT_VALID: Readonly<Record<string, (raw: string) => boolean>> = {
  IN_AADHAAR: aadhaarValid,
  BR_CPF: cpfValid,
};

/** How much text one native scan reads, below the engine's own limit, and how far scans overlap. */
const SCAN_WINDOW = 200_000;
const SCAN_OVERLAP = 200;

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

/**
 * Every check-digit-valid national ID in `text`, in UTF-16 offsets, scanned in overlapping
 * windows so a text past the native engine's scan limit is read to its end.
 */
function findNationalIds({ text, wanted }: { text: string; wanted: readonly string[] }): FoundId[] {
  const byStart = new Map<number, FoundId>();
  for (let from = 0; from < text.length; from += SCAN_WINDOW - SCAN_OVERLAP) {
    const window = text.slice(from, from + SCAN_WINDOW);
    for (const found of findEssentialPii({ text: window, entities: wanted })) {
      const raw = window.slice(found.start, found.end);
      if (!CHECK_DIGIT_VALID[found.entity]?.(raw)) continue;
      const start = from + found.start;
      byStart.set(start, { start, end: start + raw.length, entity: found.entity, raw });
    }
    if (from + SCAN_WINDOW >= text.length) break;
  }
  return [...byStart.values()].toSorted((a, b) => a.start - b.start);
}

/** Whether `[start, end)` overlaps any finding already reported. */
function overlapsAny({
  findings,
  start,
  end,
}: {
  findings: readonly PiiModelFinding[];
  start: number;
  end: number;
}): boolean {
  return findings.some((finding) => finding.start < end && start < finding.end);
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
  const missed = findNationalIds({ text, wanted })
    .map((found) => ({ found, start: toCodePoint(found.start), end: toCodePoint(found.end) }))
    .filter(({ start, end }) => !overlapsAny({ findings, start, end }));
  if (missed.length === 0) return { findings: [...findings], anonymized };
  const added = missed.map(({ found, start, end }) => ({
    entity_type: found.entity,
    score: 1,
    start,
    end,
  }));
  return {
    findings: [...findings, ...added].toSorted((a, b) => a.start - b.start),
    anonymized:
      anonymized === undefined
        ? undefined
        : maskOccurrences({ anonymized, found: missed.map(({ found }) => found) }),
  };
}

/**
 * The anonymized text with each found number masked as `<ENTITY>`, matched by its own digits:
 * the model rewrote the text around it, so its offsets no longer hold.
 */
function maskOccurrences({
  anonymized,
  found,
}: {
  anonymized: string;
  found: readonly FoundId[];
}): string {
  return found.reduce(
    (masked, { raw, entity }) => masked.split(raw).join(`<${entity}>`),
    anonymized,
  );
}
