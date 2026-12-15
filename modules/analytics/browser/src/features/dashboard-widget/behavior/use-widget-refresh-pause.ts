/**
 * How a dashboard widget stops following auto-refresh after memory refusals in a row, and holds
 * what it last ran with until it resumes (specs/analytics/dashboard-widget-resilience.feature).
 */

import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { useState } from "react";

import { nextMemoryRefusals } from "../../../model/dashboard-widget/widget-refresh-pause.ts";

/**
 * The inputs a widget runs with: the live ones, or, while it is paused after memory refusals, the
 * ones it last ran with, so nothing tells it of a later refresh (`widget-refresh-pause.ts`).
 */
export function useRefreshHold<T>({ live }: { live: T }) {
  const [held, setHeld] = useState<T | null>(null);

  /** Holds the live inputs when the widget pauses and lets go when it resumes. */
  const sync = ({ paused }: { paused: boolean }) => {
    if (paused && held === null) setHeld(live);
    if (!paused && held !== null) setHeld(null);
  };

  return { followed: held ?? live, sync };
}

interface ReadOutcome {
  readonly error: unknown;
  readonly errorUpdatedAt?: number | undefined;
  readonly dataUpdatedAt?: number | undefined;
}

/**
 * One polled read's memory refusals in a row, from React Query's update stamps: a newer memory
 * refusal adds one; a newer answer, another failure or a new query (stamps going back) starts over.
 */
export function useMemoryRefusalStreak() {
  const [streak, setStreak] = useState({ settledAt: 0, refusals: 0 });

  /** Counts the read's latest outcome, once; call it each render with the query's state. */
  const note = ({ error, errorUpdatedAt = 0, dataUpdatedAt = 0 }: ReadOutcome) => {
    const settledAt = Math.max(errorUpdatedAt, dataUpdatedAt);
    if (settledAt === streak.settledAt) return;
    const failed = errorUpdatedAt > dataUpdatedAt;
    const refusals =
      settledAt < streak.settledAt
        ? 0
        : nextMemoryRefusals({
            refusals: streak.refusals,
            code: failed ? (readHandledError(error)?.code ?? "unknown") : null,
          });
    setStreak({ settledAt, refusals });
  };

  return { refusals: streak.refusals, note };
}
