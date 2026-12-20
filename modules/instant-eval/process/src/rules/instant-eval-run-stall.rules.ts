/**
 * A run that stopped moving, as a reader sees it. A paused or drained queue holds
 * the run's own commands back, so the watchdog's failure cannot reach the row;
 * the read applies the same bound. @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type { Instant } from "@langwatch/time";

import { INSTANT_EVAL_STALL_THRESHOLD_MS } from "../eventing/instant-eval-processing-data.process.ts";
import type { InstantEvalRunRow } from "../repositories/instant-eval-run.repository.ts";

const INSTANT_EVAL_STALLED_ERROR_CODE = "instant_eval_stalled";

/**
 * The row as read at `now`: a run still going whose row has not moved for the
 * stall bound reads as failed with the stalled reason, keeping its counters. A
 * queued run is measured from its acceptance, which is what the watchdog uses.
 */
export function instantEvalRunAsRead({
  row,
  now,
}: {
  row: InstantEvalRunRow;
  now: Instant;
}): InstantEvalRunRow {
  if (row.status !== "QUEUED" && row.status !== "PLANNING" && row.status !== "RUNNING") return row;
  const since = row.status === "QUEUED" ? row.createdAt : row.updatedAt;
  if (now.epochMilliseconds - since.epochMilliseconds < INSTANT_EVAL_STALL_THRESHOLD_MS) return row;

  return { ...row, status: "FAILED", error: INSTANT_EVAL_STALLED_ERROR_CODE };
}
