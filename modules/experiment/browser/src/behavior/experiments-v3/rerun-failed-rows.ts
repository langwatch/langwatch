/**
 * Reruns the failed rows of the results view and says what changed once those runs end.
 * Fixed rows leave the failed filter, so without a message the list only gets shorter.
 */
import { toaster } from "@langwatch/design-system/toaster";
import type { ExecutionScope } from "@langwatch/experiment-contract";

import {
  failedRowsByTarget,
  groupTargetsByRows,
  rerunOutcomeOf,
} from "../../model/experiments-v3/results-view-rerun.ts";
import type {
  EvaluationResults,
  EvaluatorConfig,
  TargetConfig,
} from "../../model/experiments-v3/types.ts";
import { useEvaluationsV3Store } from "./use-evaluations-v3-store.ts";
import type { ExecutionOutcome } from "./use-execute-evaluation.ts";

export type ExecuteFailedRows = (scope: ExecutionScope) => Promise<ExecutionOutcome | undefined>;

type Run = { targetIds: string[]; rows: number[] };

/**
 * One run per set of failed rows, each only on the targets that failed them: a target that
 * passed a row is not paid for again and its passing result is left alone.
 */
export const failedRowRuns = ({
  targets,
  evaluators,
  results,
  rowCount,
  targetId,
  evaluatorId,
}: {
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
  rowCount: number;
  targetId?: string;
  evaluatorId?: string;
}): Run[] =>
  groupTargetsByRows(
    failedRowsByTarget({ targets, evaluators, results, rowCount, targetId, evaluatorId }),
  ).map(({ targetIds, rowIndices }) => ({ targetIds, rows: rowIndices }));

/** What the runs were planned against: the board, its targets and the dataset's rows. */
const boardOf = (): string => {
  const state = useEvaluationsV3Store.getState();
  const targetIds = state.targets.map((target) => target.id).join(",");
  const rows = state.getRowCount(state.activeDatasetId);
  return [state.experimentId, state.activeDatasetId, targetIds, rows].join("|");
};

/**
 * Runs each group in turn and reports once all reached `done`. Silent otherwise. The board must
 * match the plan before every run: `execute` reads the store when called, so a later run would
 * go to the wrong board. Only the rows a run covered count (a blank row is skipped).
 */
export const runAndReport = async ({
  execute,
  runs,
  evaluatorId,
}: {
  execute: ExecuteFailedRows;
  runs: Run[];
  evaluatorId?: string;
}): Promise<void> => {
  const planned = boardOf();
  const ran: Run[] = [];
  for (const run of runs) {
    if (boardOf() !== planned) return;
    const outcome = await execute({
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
