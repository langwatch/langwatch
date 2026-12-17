/**
 * Row verdicts and the counts the results menus show, worked out from the run results.
 */
import { parseEvaluationResult } from "@langwatch/evaluator-contract";

import {
  countReviewRow,
  EMPTY_REVIEW_COUNTS,
  NO_CATEGORY_KEY,
  type CategoryCounts,
  type ReviewCounts,
  type ReviewScope,
} from "./results-view-review.ts";
import {
  gradableTargets,
  gradedKeys,
  gradedKeysOfTarget,
  rangeOf,
  rawResultOf,
  targetsInScope,
  type CellStatus,
  type ResultsContext,
  type RowVerdict,
  type Scope,
} from "./results-view.ts";
import type { EvaluationResults, EvaluatorConfig, TargetConfig } from "./types.ts";

const verdictFromStatuses = ({
  targetErrored,
  statuses,
}: {
  targetErrored: boolean;
  statuses: CellStatus[];
}): RowVerdict => {
  if (targetErrored) return "failed";
  if (statuses.some((status) => status === "failed" || status === "error")) return "failed";
  // A score with no pass or fail ("processed"), or a skip, is no verdict: it neither passes
  // nor blocks a row.
  const settled = statuses.every((status) => status !== "pending" && status !== "running");
  return settled && statuses.includes("passed") ? "passed" : "neither";
};

export type ResultsSummary = {
  counts: { all: number; failed: number; passed: number };
  /** Counts for the Show group: the view's target only, whatever evaluator is picked. */
  showCounts: { all: number; failed: number; passed: number };
  failedByTarget: Record<string, number>;
  failedByEvaluator: Record<string, number>;
  /** Evaluators with at least one numeric score, so a score sort means something. */
  scoredEvaluatorIds: Set<string>;
  /** The same, per target: a score sort reads one target's scores, so it needs that target's. */
  scoredByTarget: Record<string, Set<string>>;
  /** Rows each review choice would show with the view's other filters on. */
  reviewCounts: ReviewCounts;
  /** Rows each category would show (by `categoryKey`), and No category (the empty key). */
  categoryCounts: CategoryCounts;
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
  scoredOnTarget,
}: {
  target: TargetConfig;
  rowIndex: number;
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
  scored?: Set<string>;
  scoredOnTarget?: Set<string>;
}): TargetRowRead => {
  const statusByKey = new Map<string, CellStatus>();
  const failedKeys: string[] = [];
  for (const key of gradedKeysOfTarget({ target, evaluators })) {
    const parsed = parseEvaluationResult(rawResultOf({ target, key, rowIndex, results }));
    statusByKey.set(key, parsed.status);
    if (parsed.score !== undefined) {
      scored?.add(key);
      scoredOnTarget?.add(key);
    }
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
export const combineVerdicts = (verdicts: RowVerdict[]): RowVerdict => {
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
 * Everything the menus show, in one pass over rows, targets and evaluators. A review or category
 * narrows the Show and evaluator counts; the rerun counts (`counts`, per target) never follow it.
 */
export const summariseResults = ({
  targets,
  evaluators,
  results,
  rowCount,
  targetId,
  evaluatorId,
  feedback,
}: ResultsContext & { rowCount: number; feedback?: ReviewScope } & Scope): ResultsSummary => {
  const counts = { all: rowCount, failed: 0, passed: 0 };
  const reviewCounts = { ...EMPTY_REVIEW_COUNTS };
  const categoryCounts: CategoryCounts = { [NO_CATEGORY_KEY]: 0 };
  const showCounts = { all: 0, failed: 0, passed: 0 };
  const graded = gradableTargets({ targets });
  const failedByTarget: Record<string, number> = Object.fromEntries(graded.map((t) => [t.id, 0]));
  const failedByEvaluator: Record<string, number> = Object.fromEntries(
    gradedKeys({ evaluators, targets }).map((id) => [id, 0]),
  );
  const scoredEvaluatorIds = new Set<string>();
  const scoredByTarget: Record<string, Set<string>> = Object.fromEntries(
    graded.map((t) => [t.id, new Set<string>()]),
  );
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
        scoredOnTarget: scoredByTarget[target.id],
      });
      if (read.whole === "failed") bump({ tally: failedByTarget, key: target.id });
      reads.push({ id: target.id, read });
      if (targetId !== undefined && target.id !== targetId) continue;
      read.failedKeys.forEach((key) => failedEvaluators.add(key));
    }
    const verdict = scopedVerdict({ reads, targetId, evaluatorId });
    tallyVerdict({ counts, verdict });
    const isInReview = countReviewRow({
      counts: reviewCounts,
      categoryCounts,
      isInStatus: !feedback || feedback.status === "all" || verdict === feedback.status,
      scope: feedback,
      rowIndex,
      targets,
      results,
      targetId,
    });
    if (!isInReview) continue;
    showCounts.all += 1;
    tallyVerdict({ counts: showCounts, verdict: scopedVerdict({ reads, targetId }) });
    failedEvaluators.forEach((key) => bump({ tally: failedByEvaluator, key }));
  }
  return {
    counts,
    showCounts,
    failedByTarget,
    failedByEvaluator,
    scoredEvaluatorIds,
    scoredByTarget,
    reviewCounts,
    categoryCounts,
  };
};

/** Every failed row in the whole dataset, whatever is shown. */
export const failedRowIndices = ({
  rowCount,
  ...context
}: ResultsContext & { rowCount: number } & Scope): number[] =>
  rangeOf(rowCount).filter((rowIndex) => rowVerdict({ ...context, rowIndex }) === "failed");
