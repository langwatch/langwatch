import {
  compareColumnOf,
  type CompareColumn,
} from "../../model/experiments/experiment-compare-column.ts";
import { compareDatasetOf } from "../../model/experiments/experiment-compare-dataset.ts";
import { runsOldestFirst } from "../../model/experiments/experiment-list-metrics.ts";
import type { ExperimentListRow } from "../../model/experiments/experiment-list-row.ts";
import { experimentApi } from "../experiment-api.ts";

/** A workbench experiment names its dataset in its setup, which the list row does not carry. */
const needsSetup = (row: ExperimentListRow) => row.type === "EVALUATIONS_V3" && !row.dataset;

/** A pick the list shows now, with no runs, has none to read. Any other pick is read. */
const skipsRuns = ({
  row,
  listedIds,
}: {
  row: ExperimentListRow;
  listedIds: ReadonlySet<string>;
}) => listedIds.has(row.id) && row.runsSummary.count === 0;

/**
 * One column per picked experiment: its runs (summaries, no items) and, for a workbench
 * experiment with no listed dataset, its setup. `retry` reads again what failed for one.
 */
export function useCompareColumns({
  projectId,
  experiments,
  listedIds,
}: {
  projectId: string;
  experiments: ExperimentListRow[];
  /** The picks whose row is the list's current copy. */
  listedIds: ReadonlySet<string>;
}): { columns: CompareColumn[]; retry: (id: string) => void } {
  const runs = experimentApi.useQueries((t) =>
    experiments.map((row) =>
      t.experiments.getExperimentBatchEvaluationRuns(
        { projectId, experimentId: row.id },
        {
          enabled: !skipsRuns({ row, listedIds }),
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
  const columns = experiments.map((row, at) =>
    columnFrom({
      row,
      run: runs[at]!,
      setup: setups[at]!,
      runsSkipped: skipsRuns({ row, listedIds }),
    }),
  );
  const retry = (id: string) => {
    const at = experiments.findIndex((row) => row.id === id);
    if (at < 0) return;
    if (runs[at]!.isError) void runs[at]!.refetch();
    if (setups[at]!.isError) void setups[at]!.refetch();
  };
  return { columns, retry };
}

type Read = { data?: unknown; isError: boolean; isPending: boolean };

/** One column from what its two reads say so far. */
function columnFrom({
  row,
  run,
  setup,
  runsSkipped,
}: {
  row: ExperimentListRow;
  runsSkipped: boolean;
  run: Read & {
    data?: { runs: Parameters<typeof runsOldestFirst>[0] };
    isFetching: boolean;
    isFetchedAfterMount: boolean;
  };
  setup: Read & { data?: { workbenchState?: Parameters<typeof compareDatasetOf>[0]["setup"] } };
}): CompareColumn {
  const column = compareColumnOf({
    experiment: row,
    runs: run.data ? runsOldestFirst(run.data.runs) : undefined,
    runsSkipped,
    // A failed re-read holds the cached copy too: it is shown as failed, never ranked.
    failed: run.isError,
    setupFailed: needsSetup(row) && setup.isError && !setup.data,
    dataset: compareDatasetOf({ row, setup: setup.data?.workbenchState }),
  });
  const settingUp = needsSetup(row) && setup.isPending;
  // The runs call shares its key with the list's cache: until it has read again after opening,
  // what it holds is the cached copy, which nothing is ranked from.
  const cached = run.isFetching && !run.isFetchedAfterMount;
  return (settingUp || cached) && column.state === "ready"
    ? { ...column, state: "loading" as const }
    : column;
}
