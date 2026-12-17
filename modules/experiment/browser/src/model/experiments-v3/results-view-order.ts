/**
 * The order and normalisation of the results view: which rows show, sorted how, and which parts
 * of a stored view still apply.
 */
import { parseEvaluationResult } from "@langwatch/evaluator-contract";

import { isRowInReview, type ReviewScope } from "./results-view-review.ts";
import { rowVerdict } from "./results-view-verdict.ts";
import {
  DEFAULT_RESULTS_VIEW,
  gradableTargets,
  gradedKeys,
  gradedKeysOfTarget,
  isResultsViewActive,
  rangeOf,
  rawResultOf,
  targetsInScope,
  type ResultsContext,
  type ResultsView,
  type RowVerdict,
} from "./results-view.ts";
import type { EvaluationResults, EvaluatorConfig, TargetConfig } from "./types.ts";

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
  feedback,
  ...context
}: ResultsContext & {
  view: ResultsView;
  rowCount: number;
  displayRowCount: number;
  /** What people said, for a review filter; without it no row is held back by one. */
  feedback?: ReviewScope;
}): number[] => {
  if (!isResultsViewActive(view)) return rangeOf(displayRowCount);
  const scope = { targetId: view.targetId, evaluatorId: view.evaluatorId };
  const verdicts = new Map(
    rangeOf(rowCount).map((rowIndex) => [rowIndex, rowVerdict({ ...context, ...scope, rowIndex })]),
  );
  const kept = rangeOf(rowCount).filter(
    (rowIndex) =>
      (view.status === "all" || verdicts.get(rowIndex) === view.status) &&
      isRowInReview({ scope: feedback, rowIndex, targetId: view.targetId, ...context }),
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
