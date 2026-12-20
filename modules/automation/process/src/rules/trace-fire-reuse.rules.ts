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
