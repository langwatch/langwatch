/**
 * Which workbench rows to show once results are in: a pass/fail filter, a review filter (what
 * people said) and a category filter, scoped to a target or an evaluator, and a sort. Browser-only
 * view state, worked out from the run results.
 */
import type { parseEvaluationResult } from "@langwatch/evaluator-contract";
import { toComparisonConfig } from "@langwatch/experiment-contract";

import type { EvaluationResults, EvaluatorConfig, TargetConfig } from "./types.ts";
import { isComparisonEvaluator } from "./types.ts";

export type ResultsStatusFilter = "all" | "failed" | "passed";

export type ResultsSort =
  | { type: "dataset" }
  | { type: "failures-first" }
  | { type: "score"; evaluatorId: string; direction: "asc" | "desc" };

/** What people said: marked bad or good by anyone (or one person), or nobody yet. */
export type ReviewFilter = "any" | "bad" | "good" | "unreviewed";

export type ResultsView = {
  status: ResultsStatusFilter;
  review: ReviewFilter;
  /** Reads only this person's verdicts; set only while a review is on. */
  reviewerId?: string;
  /** Rows with a result in any of these categories (letter case ignored). */
  categories: string[];
  /** Also rows whose results have no category. */
  noCategory: boolean;
  targetId?: string;
  evaluatorId?: string;
  sort: ResultsSort;
};

export type RowVerdict = "failed" | "passed" | "neither";

export const DEFAULT_RESULTS_VIEW: ResultsView = {
  status: "all",
  review: "any",
  categories: [],
  noCategory: false,
  sort: { type: "dataset" },
};

export type ResultsContext = {
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
};

export type Scope = { targetId?: string; evaluatorId?: string };

/** Whether the view narrows to a target or evaluator, hides rows or reorders them. */
export const isResultsViewActive = (view: ResultsView): boolean =>
  view.status !== "all" ||
  view.review !== "any" ||
  view.categories.length > 0 ||
  view.noCategory ||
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
export const rawResultOf = ({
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

export const targetsInScope = ({
  targets,
  targetId,
}: {
  targets: TargetConfig[];
  targetId?: string;
}): TargetConfig[] =>
  gradableTargets({ targets }).filter((target) => targetId === undefined || target.id === targetId);

export type CellStatus = ReturnType<typeof parseEvaluationResult>["status"];

export const rangeOf = (count: number): number[] => Array.from({ length: count }, (_, i) => i);
