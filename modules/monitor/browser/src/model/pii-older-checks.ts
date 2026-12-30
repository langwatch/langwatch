/** PII detection from before its price: without a payer the simple check goes on running it. */
import { isBeforePiiChecksPayer } from "@langwatch/data-privacy-contract";
import type { MonitorPiiCheckTerms } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";

import { engineBadgeOf } from "./online-evaluation-results-words.ts";

/** Times as a read sends them, an ISO timestamp; unknown where a caller holds none. */
export type PiiCheckAge = Readonly<{
  createdAt?: string | undefined;
  evaluator: Readonly<{ createdAt?: string | undefined }> | null;
}>;

/** Whether an evaluation and its evaluator are both older than the price of PII checks. */
export function isOlderThanPiiPrice(check: PiiCheckAge | undefined): boolean {
  if (check?.createdAt === undefined) return false;
  const { createdAt, evaluator } = check;
  return [createdAt, evaluator?.createdAt ?? createdAt].every((time) =>
    isBeforePiiChecksPayer({ at: Temporal.Instant.from(time).epochMilliseconds }),
  );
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
