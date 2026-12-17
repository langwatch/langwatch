/**
 * A planned wait re-runs after the delay its handler names, never sooner than `minDelayMs`.
 * Past `surfaceAfterMs` of waiting, each wait logs at warn and counts as a long wait.
 */
export const PLANNED_WAIT_CONFIG = {
  minDelayMs: 1_000,
  surfaceAfterMs: 6 * 60 * 60_000,
} as const;

/** The envelope field that carries when a job started waiting, kept across every re-stage. */
export function waitingSinceField(waitingSince: number | undefined): { __waitingSince?: number } {
  return waitingSince === undefined ? {} : { __waitingSince: waitingSince };
}

/** A job's next wait: when it started waiting, when it re-runs, and whether to surface it. */
export function plannedWaitOf({
  waitingSince,
  retryAfterMs,
  nowMs,
}: {
  waitingSince: number | undefined;
  retryAfterMs: number | undefined;
  nowMs: number;
}): { waitingSince: number; delayMs: number; surfaced: boolean } {
  const since = waitingSince ?? nowMs;
  return {
    waitingSince: since,
    delayMs: Math.max(retryAfterMs ?? 0, PLANNED_WAIT_CONFIG.minDelayMs),
    surfaced: nowMs - since >= PLANNED_WAIT_CONFIG.surfaceAfterMs,
  };
}
