/**
 * Which workbench rows to show once results are in: a pass/fail filter, scoped to a target
 * or an evaluator, and a sort. Browser-only view state, worked out from the run results.
 */
import { parseEvaluationResult } from "@langwatch/evaluator-contract";
import { toComparisonConfig } from "@langwatch/experiment-contract";

import type { EvaluationResults, EvaluatorConfig, TargetConfig } from "./types.ts";
import { isComparisonEvaluator } from "./types.ts";

export type ResultsStatusFilter = "all" | "failed" | "passed";

export type ResultsSort =
  | { type: "dataset" }
  | { type: "failures-first" }
  | { type: "score"; evaluatorId: string; direction: "asc" | "desc" };

export type ResultsView = {
  status: ResultsStatusFilter;
  targetId?: string;
  evaluatorId?: string;
  sort: ResultsSort;
};

export type RowVerdict = "failed" | "passed" | "neither";

export const DEFAULT_RESULTS_VIEW: ResultsView = { status: "all", sort: { type: "dataset" } };

type ResultsContext = {
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
};

type Scope = { targetId?: string; evaluatorId?: string };

/** Whether the view narrows to a target or evaluator, hides rows or reorders them. */
export const isResultsViewActive = (view: ResultsView): boolean =>
  view.status !== "all" ||
  view.sort.type !== "dataset" ||
  view.targetId !== undefined ||
  view.evaluatorId !== undefined;

/** Whether any run produced something to filter on. */
export const hasRunResults = ({ results }: { results: EvaluationResults }): boolean =>
  [results.targetOutputs, results.errors, results.evaluatorResults].some(
    (byTarget) => Object.keys(byTarget ?? {}).length > 0,
  );

/** The evaluators a pass/fail read can use: comparison judges give no pass or fail. */
export const gradingEvaluators = ({
  evaluators,
}: {
  evaluators: EvaluatorConfig[];
}): EvaluatorConfig[] => evaluators.filter((evaluator) => !isComparisonEvaluator(evaluator));

/** Whether a target is an evaluator graded on its own output, not a comparison judge. */
const isGradedEvaluatorTarget = ({ target }: { target: TargetConfig }): boolean =>
  target.type === "evaluator" && !toComparisonConfig(target);

/** The ids a pass or fail read can filter or sort on: grading evaluators and evaluator targets. */
export const gradedKeys = ({
  evaluators,
  targets,
}: {
  evaluators: EvaluatorConfig[];
  targets: TargetConfig[];
}): string[] => [
  ...gradingEvaluators({ evaluators }).map((evaluator) => evaluator.id),
  ...targets.filter((target) => isGradedEvaluatorTarget({ target })).map((target) => target.id),
];

/** Targets with a pass or fail read: comparison judges are not graded, so they are left out. */
export const gradableTargets = ({ targets }: { targets: TargetConfig[] }): TargetConfig[] =>
  targets.filter((target) => !(target.type === "evaluator" && toComparisonConfig(target)));

/** One raw result: an evaluator target's own result is its output, others sit per evaluator. */
const rawResultOf = ({
  target,
  key,
  rowIndex,
  results,
}: {
  target: TargetConfig;
  key: string;
  rowIndex: number;
  results: EvaluationResults;
}): unknown =>
  isGradedEvaluatorTarget({ target }) && key === target.id
    ? results.targetOutputs[target.id]?.[rowIndex]
    : results.evaluatorResults[target.id]?.[key]?.[rowIndex];

/** The result slots one target's rows are graded on, also for menus scoped to it. */
export const gradedKeysOfTarget = ({
  target,
  evaluators,
}: {
  target: TargetConfig;
  evaluators: EvaluatorConfig[];
}): string[] => {
  const keys = gradingEvaluators({ evaluators }).map((evaluator) => evaluator.id);
  if (isGradedEvaluatorTarget({ target })) keys.push(target.id);
  return keys;
};

const targetsInScope = ({
  targets,
  targetId,
}: {
  targets: TargetConfig[];
  targetId?: string;
}): TargetConfig[] =>
  gradableTargets({ targets }).filter((target) => targetId === undefined || target.id === targetId);

type CellStatus = ReturnType<typeof parseEvaluationResult>["status"];

const verdictFromStatuses = ({
  targetErrored,
  statuses,
}: {
  targetErrored: boolean;
  statuses: CellStatus[];
}): RowVerdict => {
  if (targetErrored) return "failed";
  if (statuses.some((status) => status === "failed" || status === "error")) return "failed";
  const settled = statuses.every((status) => status !== "pending" && status !== "running");
  return settled && statuses.includes("passed") ? "passed" : "neither";
};

const rangeOf = (count: number): number[] => Array.from({ length: count }, (_, i) => i);

export type ResultsSummary = {
  counts: { all: number; failed: number; passed: number };
  /** Counts for the Show group: the view's target only, whatever evaluator is picked. */
  showCounts: { all: number; failed: number; passed: number };
  failedByTarget: Record<string, number>;
  failedByEvaluator: Record<string, number>;
  /** Evaluators with at least one numeric score, so a score sort means something. */
  scoredEvaluatorIds: Set<string>;
};

type TargetRowRead = {
  statusByKey: Map<string, CellStatus>;
  whole: RowVerdict;
  failedKeys: string[];
};

/** One target's row read once: each evaluator's status, the whole verdict and what failed. */
const readTargetRow = ({
  target,
  rowIndex,
  evaluators,
  results,
  scored,
}: {
  target: TargetConfig;
  rowIndex: number;
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
  scored?: Set<string>;
}): TargetRowRead => {
  const statusByKey = new Map<string, CellStatus>();
  const failedKeys: string[] = [];
  for (const key of gradedKeysOfTarget({ target, evaluators })) {
    const parsed = parseEvaluationResult(rawResultOf({ target, key, rowIndex, results }));
    statusByKey.set(key, parsed.status);
    if (parsed.score !== undefined) scored?.add(key);
    if (parsed.status === "failed" || parsed.status === "error") failedKeys.push(key);
  }
  const targetErrored = Boolean(results.errors[target.id]?.[rowIndex]);
  const whole = verdictFromStatuses({ targetErrored, statuses: [...statusByKey.values()] });
  return { statusByKey, whole, failedKeys };
};

const verdictInScope = ({ read, evaluatorId }: { read: TargetRowRead; evaluatorId?: string }) => {
  if (evaluatorId === undefined) return read.whole;
  const status = read.statusByKey.get(evaluatorId);
  return verdictFromStatuses({
    targetErrored: false,
    statuses: status === undefined ? [] : [status],
  });
};

/** The verdict over several targets: failed on any, else passed on any. */
const combineVerdicts = (verdicts: RowVerdict[]): RowVerdict => {
  if (verdicts.includes("failed")) return "failed";
  return verdicts.includes("passed") ? "passed" : "neither";
};

type TargetRead = { id: string; read: TargetRowRead };

/** The single scope-and-combine step shared by every caller: reads narrowed to the view's scope. */
const scopedVerdict = ({
  reads,
  targetId,
  evaluatorId,
}: {
  reads: TargetRead[];
  targetId?: string;
  evaluatorId?: string;
}): RowVerdict =>
  combineVerdicts(
    reads
      .filter(({ id }) => targetId === undefined || id === targetId)
      .map(({ read }) => verdictInScope({ read, evaluatorId })),
  );

/**
 * One row's verdict: failed when any evaluator failed or errored or a target errored, passed
 * when something passed and nothing failed or is still open, otherwise neither.
 */
export const rowVerdict = ({
  rowIndex,
  targets,
  evaluators,
  results,
  targetId,
  evaluatorId,
}: ResultsContext & { rowIndex: number } & Scope): RowVerdict =>
  scopedVerdict({
    reads: targetsInScope({ targets, targetId }).map((target) => ({
      id: target.id,
      read: readTargetRow({ target, rowIndex, evaluators, results }),
    })),
    targetId,
    evaluatorId,
  });

const bump = ({ tally, key }: { tally: Record<string, number>; key: string }) => {
  const current = tally[key];
  if (current !== undefined) tally[key] = current + 1;
};

const tallyVerdict = ({
  counts,
  verdict,
}: {
  counts: { failed: number; passed: number };
  verdict: RowVerdict;
}) => {
  if (verdict === "failed") counts.failed += 1;
  else if (verdict === "passed") counts.passed += 1;
};

/**
 * Everything the menus show, in one pass over rows, targets and evaluators: the view's counts,
 * failures per target (whole dataset) and per evaluator (within the view's target).
 */
export const summariseResults = ({
  targets,
  evaluators,
  results,
  rowCount,
  targetId,
  evaluatorId,
}: ResultsContext & { rowCount: number } & Scope): ResultsSummary => {
  const counts = { all: rowCount, failed: 0, passed: 0 };
  const showCounts = { all: rowCount, failed: 0, passed: 0 };
  const graded = gradableTargets({ targets });
  const failedByTarget: Record<string, number> = Object.fromEntries(graded.map((t) => [t.id, 0]));
  const failedByEvaluator: Record<string, number> = Object.fromEntries(
    gradedKeys({ evaluators, targets }).map((id) => [id, 0]),
  );
  const scoredEvaluatorIds = new Set<string>();
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const reads: TargetRead[] = [];
    const failedEvaluators = new Set<string>();
    for (const target of graded) {
      const read = readTargetRow({
        target,
        rowIndex,
        evaluators,
        results,
        scored: scoredEvaluatorIds,
      });
      if (read.whole === "failed") bump({ tally: failedByTarget, key: target.id });
      reads.push({ id: target.id, read });
      if (targetId !== undefined && target.id !== targetId) continue;
      read.failedKeys.forEach((key) => failedEvaluators.add(key));
    }
    tallyVerdict({ counts, verdict: scopedVerdict({ reads, targetId, evaluatorId }) });
    tallyVerdict({ counts: showCounts, verdict: scopedVerdict({ reads, targetId }) });
    failedEvaluators.forEach((key) => bump({ tally: failedByEvaluator, key }));
  }
  return { counts, showCounts, failedByTarget, failedByEvaluator, scoredEvaluatorIds };
};

/** Every failed row in the whole dataset, whatever is shown. */
export const failedRowIndices = ({
  rowCount,
  ...context
}: ResultsContext & { rowCount: number } & Scope): number[] =>
  rangeOf(rowCount).filter((rowIndex) => rowVerdict({ ...context, rowIndex }) === "failed");

/** What rerunning failed rows changed, in words; nothing when no row got a verdict. */
export const rerunOutcomeOf = ({
  rows,
  ...context
}: ResultsContext & { rows: number[] } & Scope):
  | {
      title: string;
      description?: string;
      type: "success" | "info";
    }
  | undefined => {
  const verdicts = rows.map((rowIndex) => rowVerdict({ ...context, rowIndex }));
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

const scoreOfRow = ({
  rowIndex,
  evaluatorId,
  targetId,
  targets,
  results,
}: {
  rowIndex: number;
  evaluatorId: string;
  targetId?: string;
  targets: TargetConfig[];
  results: EvaluationResults;
}): number | undefined => {
  const scores = targetsInScope({ targets, targetId })
    .map(
      (target) =>
        parseEvaluationResult(rawResultOf({ target, key: evaluatorId, rowIndex, results })).score,
    )
    .filter((score): score is number => score !== undefined);
  if (scores.length === 0) return undefined;
  return scores.reduce((sum, score) => sum + score, 0) / scores.length;
};

const VERDICT_RANK: Record<RowVerdict, number> = { failed: 0, neither: 1, passed: 2 };

/**
 * The dataset indices to show, in display order. Without an active view this is every display
 * row. With one it is the real rows only (the empty trailing row is hidden), filtered and sorted,
 * with ties kept in dataset order.
 */
export const visibleRowIndices = ({
  view,
  rowCount,
  displayRowCount,
  ...context
}: ResultsContext & {
  view: ResultsView;
  rowCount: number;
  displayRowCount: number;
}): number[] => {
  if (!isResultsViewActive(view)) return rangeOf(displayRowCount);
  const scope = { targetId: view.targetId, evaluatorId: view.evaluatorId };
  const verdicts = new Map(
    rangeOf(rowCount).map((rowIndex) => [rowIndex, rowVerdict({ ...context, ...scope, rowIndex })]),
  );
  const kept = rangeOf(rowCount).filter(
    (rowIndex) => view.status === "all" || verdicts.get(rowIndex) === view.status,
  );
  return sortedRows({ view, kept, verdicts, context });
};

type SortInput = {
  view: ResultsView;
  kept: number[];
  verdicts: Map<number, RowVerdict>;
  context: ResultsContext;
};

/** The kept rows in the view's order; ties and unsorted views keep dataset order. */
const sortedRows = ({ view, kept, verdicts, context }: SortInput): number[] => {
  const { sort } = view;
  if (sort.type === "failures-first") {
    return kept.toSorted(
      (a, b) => VERDICT_RANK[verdicts.get(a)!] - VERDICT_RANK[verdicts.get(b)!] || a - b,
    );
  }
  if (sort.type !== "score") return kept;
  const scores = new Map(
    kept.map((rowIndex) => [
      rowIndex,
      scoreOfRow({ ...context, rowIndex, evaluatorId: sort.evaluatorId, targetId: view.targetId }),
    ]),
  );
  const sign = sort.direction === "asc" ? 1 : -1;
  return kept.toSorted((a, b) => {
    const scoreA = scores.get(a);
    const scoreB = scores.get(b);
    if (scoreA === undefined || scoreB === undefined) {
      return (scoreA === undefined ? 1 : 0) - (scoreB === undefined ? 1 : 0) || a - b;
    }
    return sign * (scoreA - scoreB) || a - b;
  });
};

/**
 * Drops only the parts of the view that no longer apply: a removed target, or an evaluator or sort
 * key the chosen target does not grade. The stored view is left alone, so it applies again if the
 * target comes back (for example after an undo).
 */
export const normaliseResultsView = ({
  view,
  targets,
  evaluators,
}: {
  view: ResultsView;
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
}): ResultsView => {
  const chosen = gradableTargets({ targets }).find((t) => t.id === view.targetId);
  const targetGone = view.targetId !== undefined && chosen === undefined;
  const known = new Set(
    chosen
      ? gradedKeysOfTarget({ target: chosen, evaluators })
      : gradedKeys({ evaluators, targets }),
  );
  const evaluatorGone = view.evaluatorId !== undefined && !known.has(view.evaluatorId);
  const sortGone = view.sort.type === "score" && !known.has(view.sort.evaluatorId);
  if (!targetGone && !evaluatorGone && !sortGone) return view;
  return {
    ...view,
    targetId: targetGone ? undefined : view.targetId,
    evaluatorId: evaluatorGone ? undefined : view.evaluatorId,
    sort: sortGone ? DEFAULT_RESULTS_VIEW.sort : view.sort,
  };
};
