import type { Instant } from "@langwatch/time";

/**
 * A trace fires only within a day of its start, so a fire recorded longer ago than this belongs
 * to an earlier trace that reused the id after retention: it no longer holds a new match back.
 * Spec: specs/unmatchable-conditions.feature.
 */
export const TRACE_FIRE_REUSE_AFTER_DAYS = 7;

/** Fires recorded before this instant belong to an earlier trace with the same id. */
export function traceFireReuseCutoff(now: Instant): Instant {
  return now.subtract({ hours: TRACE_FIRE_REUSE_AFTER_DAYS * 24 });
}

/**
 * The id of a dataset row a fire adds. A first fire keeps the id it always had, ending in its
 * index; a fire of a reused trace id ends in `-r<earlier fire time>`, so no trace id can make one
 * read as the other, and every retry of it writes the same id.
 */
export function datasetRowIdOf(input: {
  triggerId: string;
  traceId: string;
  lapsedFireAtMs?: number;
  index: number;
}): string {
  const firing = input.lapsedFireAtMs === undefined ? "" : `-r${input.lapsedFireAtMs.toString(36)}`;
  return `${input.triggerId}-${input.traceId}-${input.index}${firing}`;
}
