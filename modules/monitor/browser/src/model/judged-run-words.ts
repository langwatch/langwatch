/** What one judged run says beside its verdict: its reason, and its time and cost. Pure. */
import { formatCost, formatDuration } from "@langwatch/design-system/display-formatters";

import { skipWordsOf } from "./online-evaluation-test-row.ts";

/** One judged run, whether its row is a trace, a dataset's or a typed one. */
export type JudgedRun = Readonly<{
  status: string;
  details: string | null;
  /** Why an error failed, as the server named it. */
  failureCause?: string | undefined;
  /** Null for a run that reported no cost, and for a member without `cost:view`. */
  costUsd: number | null;
  durationMs?: number | undefined;
}>;

/** Why it was judged so, or why it was not judged; undefined when the run does not say. */
export function runReasonOf({ status, details }: JudgedRun): string | undefined {
  if (status === "skipped") return skipWordsOf(details);
  return details?.trim() || undefined;
}

/** "1.2s · $0.0003", of what is known; "" when neither is. */
export function runFactsOf({ durationMs, costUsd }: JudgedRun): string {
  return [
    durationMs === undefined ? "" : formatDuration(durationMs),
    // A run that called no model costs nothing, which needs no words.
    costUsd === null || costUsd === 0 ? "" : formatCost(costUsd),
  ]
    .filter((part) => part !== "")
    .join(" · ");
}
