/**
 * A run that stopped moving, as a reader sees it. A paused or drained queue holds
 * the run's own commands back, so the watchdog's failure cannot reach the row;
 * the read applies the same bound. @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type { Instant } from "@langwatch/time";

import type { InstantEvalStoredStatus } from "./instant-eval-run-status.rules.ts";

const INSTANT_EVAL_STALLED_ERROR_CODE = "instant_eval_stalled";

/**
 * How much later than the pipeline a read calls the run stalled. The row is stamped a moment
 * before the pipeline's own clock, so without it a read could say failed while the pipeline
 * still starts; with it, a run that reads as stalled is one the pipeline will stall too.
 */
export const INSTANT_EVAL_STALL_READ_GRACE_MS = 60_000;

interface RunTimes {
  status: InstantEvalStoredStatus;
  error: string | null;
  createdAt: Instant;
  updatedAt: Instant;
}

/**
 * The row as read at `now`: a run still going whose row has not moved for the
 * stall bound reads as failed with the stalled reason, keeping its counters. A
 * queued run is measured from its acceptance, which is what the watchdog uses.
 */
export function instantEvalRunAsRead<Row extends RunTimes>({
  row,
  now,
  stallThresholdMs,
}: {
  row: Row;
  now: Instant;
  stallThresholdMs: number;
}): Row {
  if (row.status !== "QUEUED" && row.status !== "PLANNING" && row.status !== "RUNNING") return row;
  const since = row.status === "QUEUED" ? row.createdAt : row.updatedAt;
  const elapsedMs = now.epochMilliseconds - since.epochMilliseconds;
  if (elapsedMs < stallThresholdMs + INSTANT_EVAL_STALL_READ_GRACE_MS) return row;

  return { ...row, status: "FAILED", error: INSTANT_EVAL_STALLED_ERROR_CODE };
}

/** A stored run still going that already reads as stalled: its work must not go on. */
export function isInstantEvalRunStalled(input: {
  row: RunTimes;
  now: Instant;
  stallThresholdMs: number;
}): boolean {
  return input.row.status !== "FAILED" && instantEvalRunAsRead(input).status === "FAILED";
}
