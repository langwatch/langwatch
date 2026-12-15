import type { ExperimentRun } from "@langwatch/experiment-contract";

import {
  compareColumnOf,
  type CompareColumn,
  type CompareDataset,
} from "../experiment-compare-column.ts";
import type { ExperimentListRow } from "../experiment-list-row.ts";

export type EvaluatorSpec = {
  name: string;
  passed?: number;
  score?: number | null;
  /** Items decided; defaults to the run's items. `null`: the server did not count. */
  decided?: number | null;
};

export type RunSpec = {
  n?: number;
  items?: number;
  progress?: number;
  targets?: number;
  repeat?: number;
  finished?: boolean;
  stopped?: boolean;
  /** A stopped run that also carries a finish time. */
  stoppedAndFinished?: boolean;
  cost?: number;
  latency?: number;
  evaluators?: Record<string, EvaluatorSpec>;
};

const targetOf = (id: string) => ({ id, name: id, type: "prompt" });

/** A finished run of `items` items with a "correct" pass rate unless told otherwise. */
export function runOf(spec: RunSpec = {}): ExperimentRun {
  const n = spec.n ?? 1;
  const items = spec.items ?? 200;
  const evaluators = spec.evaluators ?? { correct: { name: "correct", passed: 0.8 } };
  const finished = spec.finished ?? (!spec.stopped || !!spec.stoppedAndFinished);
  return {
    experimentId: "e",
    runId: `r${n}`,
    workflowVersion: null,
    timestamps: {
      createdAt: n * 1000,
      updatedAt: n * 1000 + 500,
      finishedAt: finished ? n * 1000 + 600 : null,
      stoppedAt: spec.stopped || spec.stoppedAndFinished ? n * 1000 + 600 : null,
    },
    progress: spec.progress ?? items,
    total: items,
    repeat: spec.repeat ?? null,
    targets: Array.from({ length: spec.targets ?? 1 }, (_, at) => targetOf(`t${at}`)),
    summary: {
      datasetCost: spec.cost ?? 0.4,
      evaluationsCost: 0.1,
      datasetAverageDuration: spec.latency ?? 900,
      evaluations: Object.fromEntries(
        Object.entries(evaluators).map(([id, evaluator]) => [
          id,
          {
            name: evaluator.name,
            averageScore: evaluator.score ?? evaluator.passed ?? null,
            ...(evaluator.passed === undefined ? {} : { averagePassed: evaluator.passed }),
            ...(evaluator.passed === undefined || evaluator.decided === null
              ? {}
              : { decidedItems: evaluator.decided ?? items }),
          },
        ]),
      ),
    },
  };
}

/** A list row that agrees with the newest of `runs`. */
export function rowOf({
  id,
  runs,
  dataset,
}: {
  id: string;
  runs: ExperimentRun[];
  dataset?: { id: string; name: string };
}): ExperimentListRow {
  const newest = runs.at(-1)!;
  return {
    id,
    slug: id,
    name: `Experiment ${id}`,
    type: "BATCH_EVALUATION_V2",
    createdAt: new Date(0),
    archivedAt: null,
    projectId: "p",
    updatedAt: 0,
    workflowId: null,
    workbenchState: null,
    ...(dataset ? { dataset } : {}),
    runsSummary: {
      count: runs.length,
      primaryMetric: null,
      latestRun: { timestamps: newest.timestamps },
    },
  };
}

/** A ready column for `id` on one recorded dataset, from a single run. */
export function columnOf({
  id,
  run = runOf(),
  dataset = { key: "dataset:d1", name: "Tickets" },
}: {
  id: string;
  run?: ExperimentRun;
  dataset?: CompareDataset;
}): CompareColumn {
  return compareColumnOf({
    experiment: rowOf({ id, runs: [run] }),
    runs: [run],
    failed: false,
    dataset,
  });
}

/** A column whose single run passed `rate` percent of `items` items. */
export const rated = ({
  id,
  rate,
  items = 200,
  dataset,
}: {
  id: string;
  rate: number;
  items?: number;
  dataset?: CompareDataset;
}) =>
  columnOf({
    id,
    dataset,
    run: runOf({ items, evaluators: { c: { name: "correct", passed: rate / 100 } } }),
  });
