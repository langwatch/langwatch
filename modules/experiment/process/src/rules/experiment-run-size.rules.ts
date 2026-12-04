import type { ExperimentRunSize, ExperimentRunTotals } from "@langwatch/experiment-contract";
import { Temporal } from "@langwatch/time";

import type {
  ExperimentRunCount,
  ExperimentRunResultSize,
  ExperimentRunTargetSize,
  ExperimentRunTimes,
} from "../repositories/experiment-run-size.repository.ts";
import { runOccurredAtWindow } from "./experiment-run-occurred-at.rules.ts";

/** An unfinished run nothing has written to for this long was interrupted, as the page reads it. */
const INTERRUPTED_AFTER_MS = 5 * 60 * 1000;
/** Before any run was stored; an earlier creation time was never set. */
const EARLIEST_RUN_AT = Temporal.Instant.from("2020-01-01T00:00:00Z").epochMilliseconds;
const UNDATED_RUN_MS = 31 * 24 * 60 * 60 * 1000;

/** The window one run's results are read in; a month for a run whose creation time is missing. */
export function runSizeWindowOf({ createdAt, updatedAt }: ExperimentRunTimes): {
  from: number;
  to: number;
} {
  const until = Math.max(updatedAt, createdAt);
  const from = createdAt < EARLIEST_RUN_AT ? until - UNDATED_RUN_MS : createdAt;
  return runOccurredAtWindow({ createdAt: from, updatedAt: until });
}

/** Whether a run carries a time its results can be looked for around. */
export function isDatedRun({ createdAt, updatedAt }: ExperimentRunTimes): boolean {
  return Math.max(createdAt, updatedAt) >= EARLIEST_RUN_AT;
}

export function runTotalsOf({
  count,
  nowMs,
}: {
  count: ExperimentRunCount;
  nowMs: number;
}): ExperimentRunTotals {
  const { experimentId, runs, unfinishedRuns, lastRunAt, lastRunAtAsOf, lastUnfinishedUpdateAt } =
    count;
  return {
    experimentId,
    runs,
    unfinishedRuns,
    running:
      lastUnfinishedUpdateAt !== undefined &&
      nowMs - lastUnfinishedUpdateAt <= INTERRUPTED_AFTER_MS,
    lastRunAt,
    lastRunAtAsOf,
  };
}

/** One run's size: what its stored targets declare, or what its results hold if that is more. */
export function runSizeOf({
  run,
  target,
  result,
}: {
  run: ExperimentRunTimes;
  target: ExperimentRunTargetSize;
  result: ExperimentRunResultSize | undefined;
}): ExperimentRunSize {
  return {
    runId: run.runId,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    finishedAt: run.finishedAt,
    stoppedAt: run.stoppedAt,
    rows: result?.rows ?? 0,
    targets: Math.max(target.targets, result?.targets ?? 0),
    evaluators: result?.evaluators ?? 0,
    metadataKeys: target.metadataKeys,
    targetsBytes: target.targetsBytes,
    items: result?.items ?? 0,
    itemsBytes: result?.itemsBytes ?? 0,
    biggestCellBytes: result?.biggestCellBytes ?? 0,
  };
}
