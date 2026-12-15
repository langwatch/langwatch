import {
  compareColumnOf,
  type CompareColumn,
} from "../../model/experiments/experiment-compare-column.ts";
import { compareDatasetOf } from "../../model/experiments/experiment-compare-dataset.ts";
import { runsOldestFirst } from "../../model/experiments/experiment-list-metrics.ts";
import type { ExperimentListRow } from "../../model/experiments/experiment-list-row.ts";
import { experimentApi } from "../experiment-api.ts";

/** A workbench experiment names its dataset in its setup, which the list row does not carry. */
const needsSetup = (row: ExperimentListRow) =>
  row.type === "EVALUATIONS_V3" && !row.dataset && row.runsSummary.count > 0;

/**
 * One column per picked experiment: its runs (summaries, no items) and, for a workbench
 * experiment with no listed dataset, its setup. Two reads at most per experiment, both here.
 * Opening reads the runs again, so a column is never older than the moment it was opened.
 */
export function useCompareColumns({
  projectId,
  experiments,
}: {
  projectId: string;
  experiments: ExperimentListRow[];
}): CompareColumn[] {
  const runs = experimentApi.useQueries((t) =>
    experiments.map((row) =>
      t.experiments.getExperimentBatchEvaluationRuns(
        { projectId, experimentId: row.id },
        {
          enabled: row.runsSummary.count > 0,
          refetchOnWindowFocus: false,
          retry: false,
          staleTime: 0,
        },
      ),
    ),
  );
  const setups = experimentApi.useQueries((t) =>
    experiments.map((row) =>
      t.experiments.getEvaluationsV3BySlug(
        { projectId, experimentSlug: row.slug },
        { enabled: needsSetup(row), refetchOnWindowFocus: false, retry: false, staleTime: 0 },
      ),
    ),
  );
  return experiments.map((row, at) => {
    const run = runs[at]!;
    const setup = setups[at]!;
    const column = compareColumnOf({
      experiment: row,
      runs: run.data ? runsOldestFirst(run.data.runs) : undefined,
      failed: run.isError && !run.data,
      dataset: compareDatasetOf({ row, setup: setup.data?.workbenchState }),
    });
    const settingUp = needsSetup(row) && setup.isPending;
    return settingUp && column.state === "ready" ? { ...column, state: "loading" } : column;
  });
}
