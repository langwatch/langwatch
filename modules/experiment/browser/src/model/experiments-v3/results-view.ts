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
}): { evaluatorIds: string[]; evaluatorTargetIds: string[] } => ({
  evaluatorIds: gradingEvaluators({ evaluators }).map((evaluator) => evaluator.id),
  evaluatorTargetIds: targets
    .filter((target) => isGradedEvaluatorTarget({ target }))
    .map((target) => target.id),
});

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

/** The result slots one target's row is graded on. */
const resultKeysOf = ({
  target,
  evaluators,
  evaluatorId,
}: {
  target: TargetConfig;
  evaluators: EvaluatorConfig[];
  evaluatorId?: string;
}): string[] => {
  const keys = gradingEvaluators({ evaluators }).map((evaluator) => evaluator.id);
  if (isGradedEvaluatorTarget({ target })) keys.push(target.id);
  return evaluatorId === undefined ? keys : keys.filter((key) => key === evaluatorId);
};

const targetsInScope = ({
  targets,
  targetId,
}: {
  targets: TargetConfig[];
  targetId?: string;
}): TargetConfig[] =>
  targetId === undefined ? targets : targets.filter((target) => target.id === targetId);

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

const verdictForTarget = ({
  target,
  rowIndex,
  evaluators,
  results,
  evaluatorId,
}: {
  target: TargetConfig;
  rowIndex: number;
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
  evaluatorId?: string;
}): RowVerdict =>
  verdictFromStatuses({
    targetErrored: evaluatorId === undefined && Boolean(results.errors[target.id]?.[rowIndex]),
    statuses: resultKeysOf({ target, evaluators, evaluatorId }).map(
      (key) => parseEvaluationResult(rawResultOf({ target, key, rowIndex, results })).status,
    ),
  });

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
}: ResultsContext & { rowIndex: number } & Scope): RowVerdict => {
  const verdicts = targetsInScope({ targets, targetId }).map((target) =>
    verdictForTarget({ target, rowIndex, evaluators, results, evaluatorId }),
  );
  if (verdicts.includes("failed")) return "failed";
  return verdicts.includes("passed") ? "passed" : "neither";
};

const rangeOf = (count: number): number[] => Array.from({ length: count }, (_, i) => i);

/** How many of the dataset's real rows are failed and passed in this scope. */
export const countRowsByVerdict = ({
  rowCount,
  ...context
}: ResultsContext & { rowCount: number } & Scope): {
  all: number;
  failed: number;
  passed: number;
} => {
  const counts = { all: rowCount, failed: 0, passed: 0 };
  for (const rowIndex of rangeOf(rowCount)) {
    const verdict = rowVerdict({ ...context, rowIndex });
    if (verdict === "failed") counts.failed += 1;
    if (verdict === "passed") counts.passed += 1;
  }
  return counts;
};

export type ResultsSummary = {
  counts: { all: number; failed: number; passed: number };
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
  scored: Set<string>;
}): TargetRowRead => {
  const statusByKey = new Map<string, CellStatus>();
  const failedKeys: string[] = [];
  for (const key of resultKeysOf({ target, evaluators })) {
    const parsed = parseEvaluationResult(rawResultOf({ target, key, rowIndex, results }));
    statusByKey.set(key, parsed.status);
    if (parsed.score !== undefined) scored.add(key);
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

const bump = ({ tally, key }: { tally: Record<string, number>; key: string }) => {
  if (key in tally) tally[key] += 1;
};

const tallyVerdict = ({
  counts,
  scoped,
}: {
  counts: { failed: number; passed: number };
  scoped: RowVerdict[];
}) => {
  if (scoped.includes("failed")) counts.failed += 1;
  else if (scoped.includes("passed")) counts.passed += 1;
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
  const failedByTarget: Record<string, number> = Object.fromEntries(targets.map((t) => [t.id, 0]));
  const failedByEvaluator: Record<string, number> = Object.fromEntries(
    Object.values(gradedKeys({ evaluators, targets }))
      .flat()
      .map((id) => [id, 0]),
  );
  const scoredEvaluatorIds = new Set<string>();
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const scoped: RowVerdict[] = [];
    const failedEvaluators = new Set<string>();
    for (const target of targets) {
      const read = readTargetRow({
        target,
        rowIndex,
        evaluators,
        results,
        scored: scoredEvaluatorIds,
      });
      if (read.whole === "failed") bump({ tally: failedByTarget, key: target.id });
      if (targetId !== undefined && target.id !== targetId) continue;
      scoped.push(verdictInScope({ read, evaluatorId }));
      read.failedKeys.forEach((key) => failedEvaluators.add(key));
    }
    tallyVerdict({ counts, scoped });
    failedEvaluators.forEach((key) => bump({ tally: failedByEvaluator, key }));
  }
  return { counts, failedByTarget, failedByEvaluator, scoredEvaluatorIds };
};

/** Every failed row in the whole dataset, whatever is shown. */
export const failedRowIndices = ({
  rowCount,
  ...context
}: ResultsContext & { rowCount: number } & Scope): number[] =>
  rangeOf(rowCount).filter((rowIndex) => rowVerdict({ ...context, rowIndex }) === "failed");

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

/** Falls back to all rows, unsorted, when the chosen target or evaluator is gone. */
export const normaliseResultsView = ({
  view,
  targets,
  evaluators,
}: {
  view: ResultsView;
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
}): ResultsView => {
  const targetGone = view.targetId !== undefined && !targets.some((t) => t.id === view.targetId);
  const knownKeys = new Set([
    ...gradingEvaluators({ evaluators }).map((evaluator) => evaluator.id),
    ...targets.filter((t) => t.type === "evaluator").map((t) => t.id),
  ]);
  const evaluatorGone = view.evaluatorId !== undefined && !knownKeys.has(view.evaluatorId);
  const sortGone = view.sort.type === "score" && !knownKeys.has(view.sort.evaluatorId);
  if (!targetGone && !evaluatorGone && !sortGone) return view;
  return DEFAULT_RESULTS_VIEW;
};
