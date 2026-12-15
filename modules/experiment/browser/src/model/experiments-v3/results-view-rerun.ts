/**
 * Rerun failed: which rows each target failed, how they group into runs, and what a rerun fixed.
 */
import { combineVerdicts, failedRowIndices, rowVerdict } from "./results-view-verdict.ts";
import { targetsInScope, type ResultsContext, type Scope } from "./results-view.ts";

export type FailedRowRun = { targetIds: string[]; rows: number[] };

/** A rerun that would run more cells than this (a row on a target) asks before it starts. */
export const RERUN_CONFIRM_ABOVE_CELLS = 25;

/** The question asked before a large rerun: every cell reruns with all of its evaluators. */
export const rerunQuestion = ({
  rows,
  cells,
}: {
  rows: number;
  cells: number;
}): { title: string; description: string } => ({
  title: `Rerun ${rows} failed ${rows === 1 ? "row" : "rows"}?`,
  description: `This reruns ${cells} ${cells === 1 ? "result" : "results"} with all their evaluators, which may add to your model costs.`,
});

/** What a rerun plan would run: the distinct rows, and the cells (row times target). */
export const rerunSizeOf = (runs: FailedRowRun[]): { rows: number; cells: number } => ({
  rows: new Set(runs.flatMap((run) => run.rows)).size,
  cells: runs.reduce((sum, run) => sum + run.rows.length * run.targetIds.length, 0),
});

/**
 * One run per set of failed rows, each only on the targets that failed them: a target that
 * passed a row is not paid for again and its passing result is left alone.
 */
export const failedRowRuns = (
  args: ResultsContext & { rowCount: number } & Scope,
): FailedRowRun[] =>
  groupTargetsByRows(failedRowsByTarget(args)).map(({ targetIds, rowIndices }) => ({
    targetIds,
    rows: rowIndices,
  }));

/** The failed rows of each target with any, over the whole dataset. */
export const failedRowsByTarget = ({
  rowCount,
  targetId,
  ...context
}: ResultsContext & { rowCount: number } & Scope): { targetId: string; rowIndices: number[] }[] =>
  targetsInScope({ targets: context.targets, targetId })
    .map((target) => ({
      targetId: target.id,
      rowIndices: failedRowIndices({ ...context, rowCount, targetId: target.id }),
    }))
    .filter(({ rowIndices }) => rowIndices.length > 0);

/** Targets that failed the same rows go in one run; each distinct set of rows is its own. */
export const groupTargetsByRows = (
  failed: { targetId: string; rowIndices: number[] }[],
): { targetIds: string[]; rowIndices: number[] }[] => {
  const groups = new Map<string, { targetIds: string[]; rowIndices: number[] }>();
  for (const { targetId, rowIndices } of failed) {
    const group = groups.get(rowIndices.join(","));
    if (group) group.targetIds.push(targetId);
    else groups.set(rowIndices.join(","), { targetIds: [targetId], rowIndices });
  }
  return [...groups.values()];
};

/**
 * What rerunning failed rows changed, in words; nothing when no row got a verdict. Each run
 * names the rows it actually ran, and a row is read on the targets that were rerun.
 */
export const rerunOutcomeOf = ({
  runs,
  evaluatorId,
  ...context
}: ResultsContext & { runs: FailedRowRun[] } & Pick<Scope, "evaluatorId">):
  | {
      title: string;
      description?: string;
      type: "success" | "info";
    }
  | undefined => {
  const rows = [...new Set(runs.flatMap((run) => run.rows))].toSorted((a, b) => a - b);
  const verdicts = rows.map((rowIndex) =>
    combineVerdicts(
      runs
        .filter((run) => run.rows.includes(rowIndex))
        .flatMap((run) => run.targetIds)
        .map((targetId) => rowVerdict({ ...context, rowIndex, targetId, evaluatorId })),
    ),
  );
  const passed = verdicts.filter((verdict) => verdict === "passed").length;
  const failed = verdicts.filter((verdict) => verdict === "failed").length;
  if (passed + failed === 0) return undefined;
  const of = `${passed} of ${rows.length} rerun ${rows.length === 1 ? "row" : "rows"} now`;
  return {
    title: `${of} ${passed === 1 ? "passes" : "pass"}`,
    description: failed > 0 ? `${failed} still ${failed === 1 ? "fails" : "fail"}.` : undefined,
    type: passed > 0 ? "success" : "info",
  };
};
