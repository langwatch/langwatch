/**
 * Which PII evaluators and guardrails are older than their price: without a payer those keep the
 * check inside LangWatch, and newer ones are asked for a payer.
 * Spec: modules/data-privacy/specs/pii-existing-checks-keep-running.feature
 */
import { type Instant, Temporal } from "@langwatch/time";

/**
 * From this moment a new PII check needs a payer. Keep it at the day this goes live or the day
 * `release_pii_checks_need_payer` is switched on, whichever is later: a check made before that
 * switch may never have been shown its price. A later date only lets more checks run for free.
 */
export const PII_CHECKS_PAYER_SINCE = "2027-01-12T00:00:00Z";

/** The moment in epoch ms; infinite for a text that is no moment, so every check is older. */
export function piiChecksPayerSince(since: string = PII_CHECKS_PAYER_SINCE): number {
  try {
    return Temporal.Instant.from(since).epochMilliseconds;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** The date of a check that keeps its age, whatever the moment the price starts. */
const BEFORE_EVERY_PRICE = Temporal.Instant.fromEpochMilliseconds(0);

/** What dates an online evaluation's PII check: its own moment, or its evaluator's versions. */
export type PiiCheckDating =
  | Readonly<{ kind: "own_date"; at: Instant }>
  | Readonly<{ kind: "evaluator_versions" }>;

/**
 * An online evaluation without a saved evaluator has its own date. So has one that a later edit
 * gave its first evaluator: `movedAt` stays null until it is moved from one evaluator to another,
 * or turned into another check without one. An older one that is moved keeps its age.
 */
export function piiCheckDatingOf({
  madeAt,
  movedAt,
  evaluatorMadeAt,
  keepsAge = false,
}: {
  madeAt: Instant;
  movedAt: Instant | null;
  /** Null for one that runs no saved evaluator. */
  evaluatorMadeAt: Instant | null;
  /** It was older than the price when it was moved to the PII evaluator it runs now. */
  keepsAge?: boolean | undefined;
}): PiiCheckDating {
  if (keepsAge) return { kind: "own_date", at: BEFORE_EVERY_PRICE };
  const at = movedAt ?? madeAt;
  const gotEvaluatorLater =
    evaluatorMadeAt !== null &&
    isBeforePiiChecksPayer({ at: at.epochMilliseconds }) &&
    !isBeforePiiChecksPayer({ at: evaluatorMadeAt.epochMilliseconds });
  const isOwn = evaluatorMadeAt === null || gotEvaluatorLater;
  return isOwn ? { kind: "own_date", at } : { kind: "evaluator_versions" };
}

/** Whether what was made at `at`, in epoch ms, is older than the price. */
export function isBeforePiiChecksPayer({ at, since }: { at: number; since?: string }): boolean {
  return !(at >= piiChecksPayerSince(since));
}
