import type { ExperimentRun } from "@langwatch/experiment-contract";

import { runsAreFresh } from "./experiment-list-freshness.ts";
import {
  metricsOfRuns,
  pooledValue,
  runCost,
  runsOldestFirst,
  type ListMetric,
} from "./experiment-list-metrics.ts";
import { listedSummaryOf, type ExperimentListRow } from "./experiment-list-row.ts";

/** The dataset an experiment is set up with; no key when nothing recorded which one. */
export type CompareDataset = { key?: string; name?: string };

export type CompareScore = {
  metric: ListMetric;
  value: number;
  /** Items the scorer passed or failed; undefined when the server did not count them. */
  decided?: number;
};

export type CompareColumnState = "ready" | "loading" | "failed" | "no-runs" | "no-finished-run";

/** One experiment's column: what its latest finished run says, with what it cannot say left out. */
export type CompareColumn = {
  id: string;
  name: string;
  state: CompareColumnState;
  runNumber?: number;
  startedAt?: number;
  /** A newer run exists that did not finish (running or stopped), so an earlier one shows. */
  newerRunNotFinished: boolean;
  /** Cells the run planned: the items for a plain run, cells over targets and repeats otherwise. */
  cells?: number;
  targets: number;
  /** One target, each item once: the one case where a pooled number is that target's number. */
  plain: boolean;
  /** Every planned cell is done. */
  complete: boolean;
  costUsd?: number;
  latencyMs?: number;
  dataset: CompareDataset;
  scores: Record<string, CompareScore>;
};

export const scoreKeyOf = (metric: ListMetric) => `${metric.kind}:${metric.label}`;

/** An evaluator id is free text, so "constructor" must not find something already in the object. */
const noInheritedKeys = (): Record<string, CompareScore> => Object.create(null);

/**
 * A pass/fail evaluator is read by its pass rate: the average score it also reports would be a
 * second row for the same thing. Only an evaluator with no pass rate shows its score.
 */
function scoresOf(run: ExperimentRun): Record<string, CompareScore> {
  const scores = noInheritedKeys();
  const metrics = metricsOfRuns([run]);
  const passRated = new Set(
    metrics.filter((metric) => metric.kind === "passRate").map((metric) => metric.evaluatorId),
  );
  for (const metric of metrics) {
    if (metric.kind === "score" && passRated.has(metric.evaluatorId)) continue;
    const value = pooledValue({ run, metric });
    if (value === undefined) continue;
    const decided = run.summary.evaluations[metric.evaluatorId]?.decidedItems;
    scores[scoreKeyOf(metric)] = {
      metric,
      value,
      ...(metric.kind === "passRate" && decided !== undefined ? { decided } : {}),
    };
  }
  return scores;
}

/** The newest run that finished; a stopped or running one says nothing a person can rank on. */
export function latestFinishedRun(runs: ExperimentRun[]): ExperimentRun | undefined {
  return runs.findLast((run) => run.timestamps.finishedAt != null);
}

const idle = (row: ExperimentListRow) => ({
  id: row.id,
  name: row.name ?? row.slug,
  newerRunNotFinished: false,
  targets: 0,
  plain: false,
  complete: false,
  dataset: {},
  scores: noInheritedKeys(),
});

/**
 * One column from the list row and the runs read for it. `runs` is undefined while they are on
 * their way. Runs older than the list describes are not shown: they would be a wrong number.
 */
export function compareColumnOf({
  experiment,
  runs: fetched,
  failed,
  dataset,
}: {
  experiment: ExperimentListRow;
  runs: ExperimentRun[] | undefined;
  failed: boolean;
  dataset: CompareDataset;
}): CompareColumn {
  const base = { ...idle(experiment), dataset };
  const summary = listedSummaryOf(experiment);
  if (summary.count === 0) return { ...base, state: "no-runs" };
  if (failed) return { ...base, state: "failed" };
  const runs = runsOldestFirst(fetched ?? []);
  if (!fetched || !runsAreFresh({ runs, runsSummary: summary }))
    return { ...base, state: "loading" };
  const run = latestFinishedRun(runs);
  if (!run) return { ...base, state: "no-finished-run" };
  const targets = run.targets?.length ?? 0;
  return {
    ...base,
    state: "ready",
    runNumber: runs.indexOf(run) + 1,
    startedAt: run.timestamps.createdAt,
    newerRunNotFinished: runs.at(-1) !== run,
    cells: run.total ?? undefined,
    targets,
    plain: targets <= 1 && (run.repeat ?? 1) === 1,
    complete: run.total != null && run.progress === run.total,
    costUsd: runCost(run),
    latencyMs: run.summary.datasetAverageDuration,
    scores: scoresOf(run),
  };
}
