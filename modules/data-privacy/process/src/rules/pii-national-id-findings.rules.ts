/**
 * National ID numbers an evaluator check finds on their check digits, beside the model's findings:
 * the same native recognizers Strict redaction runs as its floor.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { PiiModelFinding } from "@langwatch/data-privacy-contract";
import { findEssentialPii } from "@langwatch/redaction/pii";

/** The national IDs the native engine proves by check digit, which the model may not know. */
const NATIONAL_ID_ENTITIES: readonly string[] = ["IN_AADHAAR", "BR_CPF"];

/** The national IDs a check asked for, its entity names given in any case. */
function requestedNationalIds(entities: readonly string[]): string[] {
  const requested = new Set(entities.map((name) => name.toUpperCase()));
  return NATIONAL_ID_ENTITIES.filter((entity) => requested.has(entity));
}

/** A UTF-16 offset in `text` as a code point offset, the unit the model's findings use. */
function codePointOffset({ text, offset }: { text: string; offset: number }): number {
  let count = 0;
  for (const _ of text.slice(0, offset)) count++;
  return count;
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
  const added = findEssentialPii({ text, entities: wanted })
    .map((found) => ({
      entity_type: found.entity,
      score: 1,
      start: codePointOffset({ text, offset: found.start }),
      end: codePointOffset({ text, offset: found.end }),
    }))
    .filter((finding) => !overlapsAny({ findings, start: finding.start, end: finding.end }));
  if (added.length === 0) return { findings: [...findings], anonymized };
  return {
    findings: [...findings, ...added].toSorted((a, b) => a.start - b.start),
    anonymized: anonymized === undefined ? undefined : maskNationalIds({ anonymized, wanted }),
  };
}

/** The anonymized text with the national IDs still in it masked as `<ENTITY>`. */
function maskNationalIds({
  anonymized,
  wanted,
}: {
  anonymized: string;
  wanted: readonly string[];
}): string {
  let result = "";
  let cursor = 0;
  for (const found of findEssentialPii({ text: anonymized, entities: wanted })) {
    result += `${anonymized.slice(cursor, found.start)}<${found.entity}>`;
    cursor = found.end;
  }
  return result + anonymized.slice(cursor);
}
