/** PII detection from before its price: without a payer the simple check goes on running it. */
import { isBeforePiiChecksPayer, piiCheckDatingOf } from "@langwatch/data-privacy-contract";
import type { MonitorPiiCheckTerms } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";

import { engineBadgeOf } from "./online-evaluation-results-words.ts";

/** Times as a read sends them, an ISO timestamp; unknown where a caller holds none. */
export type PiiCheckAge = Readonly<{
  createdAt?: string | undefined;
  /** Since when it runs its evaluator, or this check without one; none since it was made. */
  evaluatorSince?: string | null | undefined;
  evaluator: Readonly<{ createdAt?: string | undefined }> | null;
}>;

/**
 * Whether an evaluation and its evaluator are both older than the price of PII checks. One that
 * an edit gave its first evaluator later stays as old as it was.
 */
export function isOlderThanPiiPrice(check: PiiCheckAge | undefined): boolean {
  if (check?.createdAt === undefined) return false;
  const madeAt = Temporal.Instant.from(check.createdAt);
  const { evaluator, evaluatorSince } = check;
  const evaluatorMadeAt =
    evaluator && Temporal.Instant.from(evaluator.createdAt ?? check.createdAt);
  const dating = piiCheckDatingOf({
    madeAt,
    movedAt: evaluatorSince ? Temporal.Instant.from(evaluatorSince) : null,
    evaluatorMadeAt,
  });
  const datedAt = dating.kind === "own_date" ? dating.at : (evaluatorMadeAt ?? madeAt);
  return [madeAt, datedAt].every(({ epochMilliseconds: at }) => isBeforePiiChecksPayer({ at }));
}

/** Whether a saved evaluation detected PII before that had a price; a new one did not. */
export function ranOlderPiiDetection(
  monitor: (PiiCheckAge & Parameters<typeof engineBadgeOf>[0]) | undefined,
): boolean {
  return (
    monitor !== undefined && engineBadgeOf(monitor)?.kind === "pii" && isOlderThanPiiPrice(monitor)
  );
}

/** Whether older checks run the simple check here: not on a server that needs a licence. */
export function runsOlderPiiChecks({ kind }: Pick<MonitorPiiCheckTerms, "kind">): boolean {
  return kind !== "licensed";
}
