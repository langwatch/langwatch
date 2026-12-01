import type { ExperimentRunSizes } from "@langwatch/experiment-contract";

import type {
  ExperimentRunResultSize,
  ExperimentRunShape,
  ExperimentRunTotals,
} from "../repositories/experiment-run-size.repository.ts";

/** An unfinished run nothing has written to for this long was interrupted, as the page reads it. */
const INTERRUPTED_AFTER_MS = 5 * 60 * 1000;

/** The nearest-rank 95th percentile of the values; 0 when there are none. */
export function p95Of(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
}

/** One experiment's sizes: the highest of any measured run, and the p95 of rows per run. */
export function foldRunSizes({
  experimentId,
  totals,
  runs,
  results,
  nowMs,
}: {
  experimentId: string;
  totals: ExperimentRunTotals | undefined;
  runs: readonly ExperimentRunShape[];
  results: ReadonlyMap<string, ExperimentRunResultSize>;
  nowMs: number;
}): ExperimentRunSizes {
  const measured = runs.map((run) => ({ run, result: results.get(run.runId) }));
  const rows = measured.map(({ result }) => result?.rows ?? 0);
  return {
    experimentId,
    runs: totals?.runs ?? 0,
    measuredRuns: runs.length,
    unfinishedRuns: totals?.unfinishedRuns ?? 0,
    running:
      totals?.lastUnfinishedUpdateAt !== undefined &&
      nowMs - totals.lastUnfinishedUpdateAt <= INTERRUPTED_AFTER_MS,
    lastRunAt: totals?.lastRunAt ?? null,
    rowsPerRunP95: p95Of(rows),
    rowsPerRunMax: highestOf(rows),
    targets: highestOf(
      measured.map(({ run, result }) => Math.max(run.targets, result?.targets ?? 0)),
    ),
    evaluators: highestOf(measured.map(({ result }) => result?.evaluators ?? 0)),
    metadataKeys: highestOf(runs.map((run) => run.metadataKeys)),
    biggestCellBytes: highestOf(measured.map(({ result }) => result?.biggestCellBytes ?? 0)),
  };
}

function highestOf(values: readonly number[]): number {
  return Math.max(0, ...values);
}
