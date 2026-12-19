const HOUR_MS = 60 * 60 * 1000;

/**
 * A run still scheduled or in progress with no change for this long has lost its work: every
 * attempt updates the run, and attempts are at most ten minutes apart. Spec:
 * modules/evaluation/specs/evaluation-stuck-run-sweep.feature
 */
export const STUCK_RUN_AFTER_MS = 6 * HOUR_MS;

/** How far back a sweep looks: a run stuck for longer than this was swept already. */
export const STUCK_RUN_LOOKBACK_MS = 3 * 24 * HOUR_MS;

/** How often the sweep runs. */
export const STUCK_RUN_SWEEP_EVERY_MS = 15 * 60 * 1000;

/** The most runs one sweep ends; the next sweep takes the rest. */
export const STUCK_RUN_SWEEP_LIMIT = 500;

/** The most pages one sweep reads to find runs it may end past runs it must skip. */
export const STUCK_RUN_SWEEP_PAGES = 5;

/** The reason a member reads on a run the sweep ended. */
export const STUCK_RUN_REASON =
  "The evaluation stopped making progress and never returned a result, so it was marked as failed";

/** The run statuses that are not final. */
export const UNFINISHED_RUN_STATUSES = ["scheduled", "in_progress"] as const;

/** Whether a run already holds its ending: a result, a skip or an error. */
export function isFinishedRunStatus(status: string): boolean {
  return status === "processed" || status === "error" || status === "skipped";
}
