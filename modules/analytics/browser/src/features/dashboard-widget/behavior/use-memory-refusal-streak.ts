/**
 * One polled read's memory refusals in a row, from React Query's update stamps: a newer memory
 * refusal adds one; a newer answer, another failure, another query or stamps going back start
 * over (`model/dashboard-widget/widget-refresh-pause.ts`).
 */

import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { useState } from "react";

import { nextMemoryRefusals } from "../../../model/dashboard-widget/widget-refresh-pause.ts";

interface ReadOutcome {
  readonly error: unknown;
  readonly errorUpdatedAt?: number | undefined;
  readonly dataUpdatedAt?: number | undefined;
}

export function useMemoryRefusalStreak() {
  const [streak, setStreak] = useState({ queryKey: "", settledAt: 0, refusals: 0 });

  /** Counts the read's latest outcome, once; call it each render with the query and its state. */
  const note = ({ queryKey, outcome }: { queryKey: string; outcome: ReadOutcome }) => {
    const { error, errorUpdatedAt = 0, dataUpdatedAt = 0 } = outcome;
    const settledAt = Math.max(errorUpdatedAt, dataUpdatedAt);
    const sameQuery = streak.queryKey === queryKey;
    if (sameQuery && settledAt === streak.settledAt) return;
    // A cached query switched to can carry newer stamps, so a new query never inherits the count.
    const prior = sameQuery ? streak : { settledAt: 0, refusals: 0 };
    const failed = errorUpdatedAt > dataUpdatedAt;
    const refusals =
      settledAt < prior.settledAt
        ? 0
        : nextMemoryRefusals({
            refusals: prior.refusals,
            code: failed ? (readHandledError(error)?.code ?? "unknown") : null,
          });
    setStreak({ queryKey, settledAt, refusals });
  };

  return { refusals: streak.refusals, note };
}
