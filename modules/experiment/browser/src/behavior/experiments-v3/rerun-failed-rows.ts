/**
 * Reruns the failed rows of the results view and says what changed once those runs end.
 * Fixed rows leave the failed filter, so without a message the list only gets shorter.
 */
import { toaster } from "@langwatch/design-system/toaster";
import type { ExecutionScope } from "@langwatch/experiment-contract";

import {
  rerunOutcomeOf,
  type FailedRowRun,
} from "../../model/experiments-v3/results-view-rerun.ts";
import { useEvaluationsV3Store } from "./use-evaluations-v3-store.ts";
import type { ExecutionOutcome } from "./use-execute-evaluation.ts";

export type ExecuteFailedRows = (scope: ExecutionScope) => Promise<ExecutionOutcome | undefined>;

/** What the runs were planned against: the board, its targets and the dataset's rows. */
const boardOf = (): string => {
  const state = useEvaluationsV3Store.getState();
  const targetIds = state.targets.map((target) => target.id).join(",");
  const rows = state.getRowCount(state.activeDatasetId);
  return [state.experimentId, state.activeDatasetId, targetIds, rows].join("|");
};

/**
 * Runs each group in turn and reports once all reached `done`. Silent otherwise. Each run calls
 * the current `execute`, so it sends the board as it is then; the check before every run stops
 * the chain if the experiment, dataset, targets or row count changed. A blank row is skipped.
 */
export const runAndReport = async ({
  getExecute,
  runs,
  evaluatorId,
}: {
  getExecute: () => ExecuteFailedRows;
  runs: FailedRowRun[];
  evaluatorId?: string;
}): Promise<void> => {
  const planned = boardOf();
  const ran: FailedRowRun[] = [];
  for (const run of runs) {
    if (boardOf() !== planned) return;
    const outcome = await getExecute()({
      type: "target-rows",
      targetIds: run.targetIds,
      rowIndices: run.rows,
    });
    if (!outcome?.completed) return;
    ran.push({ ...run, rows: run.rows.filter((row) => outcome.rowIndices.includes(row)) });
  }
  if (boardOf() !== planned) return;
  const { targets, evaluators, results } = useEvaluationsV3Store.getState();
  const outcome = rerunOutcomeOf({ runs: ran, evaluatorId, targets, evaluators, results });
  if (outcome) toaster.create(outcome);
};
