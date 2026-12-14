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

/**
 * Runs each group in turn and reports once all of them reached `done`. Silent when a run never
 * started, was stopped, ended early or errored, or the board shows another experiment or
 * dataset by then. Only the rows a run actually covered count: a blank row is skipped.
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
  const before = useEvaluationsV3Store.getState();
  const ran: Run[] = [];
  for (const run of runs) {
    const outcome = await execute({
      type: "target-rows",
      targetIds: run.targetIds,
      rowIndices: run.rows,
    });
    if (!outcome?.completed) return;
    ran.push({ ...run, rows: run.rows.filter((row) => outcome.rowIndices.includes(row)) });
  }
  const after = useEvaluationsV3Store.getState();
  const isSameBoard =
    after.experimentId === before.experimentId && after.activeDatasetId === before.activeDatasetId;
  if (!isSameBoard) return;
  const { targets, evaluators, results } = after;
  const outcome = rerunOutcomeOf({ runs: ran, evaluatorId, targets, evaluators, results });
  if (outcome) toaster.create(outcome);
};
