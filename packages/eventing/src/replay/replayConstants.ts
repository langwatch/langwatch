/**
 * How far a replay's cursor sits behind the worker's clock, so an event an api with a lagging clock
 * stamped just before the run is replayed again by the next (plan pr-7536 F-9). Five minutes, the
 * queue's clock-skew allowance (`MAX_SCORE_FUTURE_SKEW_MS`, group-queue `readyScore.ts`).
 */
export const REPLAY_CURSOR_SKEW_MARGIN_MS = 5 * 60 * 1000;

/** Redis key prefix for cutoff markers: `projection-replay:cutoff:{projectionName}` */
export const CUTOFF_KEY_PREFIX = "projection-replay:cutoff:";

/** Redis key prefix for completed sets: `projection-replay:completed:{projectionName}` */
export const COMPLETED_KEY_PREFIX = "projection-replay:completed:";

/** Safety TTL for replay markers (7 days) — prevents orphaned markers from
 *  permanently blocking live processing if a replay is abandoned. */
export const MARKER_TTL_SECONDS = 7 * 24 * 3600;

/**
 * Redis key prefix for terminal "done" markers:
 * `projection-replay:done:{projectionName}:{aggregateKey}`.
 */
export const DONE_KEY_PREFIX = "projection-replay:done:";

/**
 * TTL for terminal done markers. Long enough to cover a job staged (queued but
 * never active) during a batch's pause; short enough that memory stays
 * bounded to roughly (replay throughput × this window).
 */
export const DONE_MARKER_TTL_SECONDS = 15 * 60;

/** Per-aggregate done-marker key: `projection-replay:done:{projectionName}:{aggregateKey}`. */
/** A running replay's lease on its projection: `projection-replay:live:{projectionName}`. */
export function replayLeaseKey(projectionName: string): string {
  return `projection-replay:live:${projectionName}`;
}

/** A killed replay's markers stop holding live folds back once its lease lapses. */
export const REPLAY_LEASE_TTL_SECONDS = 120;

/** A running replay renews its lease well inside the TTL. */
export const REPLAY_LEASE_RENEW_MS = 30_000;

/** A replay stops writing once its lease went this long unrenewed, half the TTL. */
export const REPLAY_LEASE_FENCE_MS = (REPLAY_LEASE_TTL_SECONDS * 1000) / 2;

/** Whether a lease last renewed at `renewedAtMs` may no longer fence a replay write at `nowMs`. */
export function isReplayLeaseStale({
  renewedAtMs,
  nowMs,
}: {
  renewedAtMs: number;
  nowMs: number;
}): boolean {
  return nowMs - renewedAtMs > REPLAY_LEASE_FENCE_MS;
}

export function doneMarkerKey(projectionName: string, aggregateKey: string): string {
  return `${DONE_KEY_PREFIX}${projectionName}:${aggregateKey}`;
}

/**
 * Compares an event against a cutoff using the same ordering as ClickHouse
 * (`EventTimestamp ASC, EventId ASC`). Returns true when the event is at or
 * before the cutoff (replay handles it).
 */
export function isAtOrBeforeCutoff({
  eventTimestamp,
  eventId,
  cutoffTimestamp,
  cutoffEventId,
}: {
  eventTimestamp: number;
  eventId: string;
  cutoffTimestamp: number;
  cutoffEventId: string;
}): boolean {
  if (eventTimestamp < cutoffTimestamp) return true;
  if (eventTimestamp > cutoffTimestamp) return false;
  return eventId <= cutoffEventId;
}

/**
 * Parses a cutoff marker string (`{timestamp}:{eventId}`) and compares
 * against an event, returning true if at or before the cutoff, false for a
 * malformed marker.
 */
export function isAtOrBeforeCutoffMarker(
  eventTimestamp: number,
  eventId: string,
  cutoffMarker: string,
): boolean {
  const colonIdx = cutoffMarker.indexOf(":");
  if (colonIdx === -1) return false;

  const cutoffTimestamp = parseInt(cutoffMarker.slice(0, colonIdx), 10);
  const cutoffEventId = cutoffMarker.slice(colonIdx + 1);

  if (!Number.isFinite(cutoffTimestamp) || cutoffEventId.length === 0) {
    return false; // Corrupted marker
  }

  return isAtOrBeforeCutoff({ eventTimestamp, eventId, cutoffTimestamp, cutoffEventId });
}
