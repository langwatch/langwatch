/**
 * The review filter: which rows people marked bad or good, or have not reviewed. A row is read
 * on the cells of the targets in scope, matched to verdicts like the thumbs match them.
 */
import { isCellInExecution } from "@langwatch/experiment-contract";

import { unwrapSingleOutputKey } from "../format-target-output.ts";
import {
  feedbackOfCell,
  isRatableCell,
  type FeedbackEntry,
  type FeedbackIndex,
} from "../result-feedback.ts";
import {
  targetsInScope,
  type ResultsStatusFilter,
  type ResultsView,
  type ReviewFilter,
} from "./results-view.ts";
import type { EvaluationResults, TargetConfig } from "./types.ts";

export type ReviewChoice = Exclude<ReviewFilter, "any">;
export type ReviewCounts = Record<ReviewChoice, number>;

export const EMPTY_REVIEW_COUNTS: ReviewCounts = { bad: 0, good: 0, unreviewed: 0 };

const CHOICES: ReviewChoice[] = ["bad", "good", "unreviewed"];

/** What the filter reads: the verdicts, the view's own parts and the rows just rated. */
export type ReviewScope = {
  index: FeedbackIndex;
  /** Rows rated since the view was set: they stay, whatever the verdict became. */
  pinned: ReadonlySet<number>;
  status: ResultsStatusFilter;
  review: ReviewFilter;
  reviewerId?: string;
};

export const reviewScopeOf = ({
  view,
  index,
  pinned,
}: {
  view: ResultsView;
  index: FeedbackIndex;
  pinned: ReadonlySet<number>;
}): ReviewScope => ({
  index,
  pinned,
  status: view.status,
  review: view.review,
  reviewerId: view.reviewerId,
});

type RowReview = { entries: readonly FeedbackEntry[]; canBeRated: boolean };

const hasOutput = (output: unknown): boolean =>
  output !== undefined && output !== null && output !== "";

/** Targets whose results people can rate: not comparison judges, not evaluator targets. */
const ratedTargets = ({
  targets,
  targetId,
}: {
  targets: TargetConfig[];
  targetId?: string;
}): TargetConfig[] =>
  targetsInScope({ targets, targetId }).filter((target) => target.type !== "evaluator");

/** A row's verdicts on the cells in scope (one person's, if picked), and if one can be rated. */
const readReview = ({
  rowIndex,
  targets,
  results,
  scope,
  targetId,
}: {
  rowIndex: number;
  targets: TargetConfig[];
  results: EvaluationResults;
  scope: ReviewScope;
  targetId?: string;
}): RowReview => {
  const entries: FeedbackEntry[] = [];
  let canBeRated = false;
  for (const target of ratedTargets({ targets, targetId })) {
    const traceId = results.targetMetadata?.[target.id]?.[rowIndex]?.traceId;
    const cell = { rowIndex, targetId: target.id, traceId };
    for (const entry of feedbackOfCell({ index: scope.index, cell })) {
      if (scope.reviewerId === undefined || entry.author?.id === scope.reviewerId) {
        entries.push(entry);
      }
    }
    canBeRated ||= isRatableCell({
      hasOutput: hasOutput(unwrapSingleOutputKey(results.targetOutputs[target.id]?.[rowIndex])),
      hasError: Boolean(results.errors[target.id]?.[rowIndex]),
      isRunning:
        results.executingCells !== undefined &&
        isCellInExecution(results.executingCells, rowIndex, target.id),
    });
  }
  return { entries, canBeRated };
};

/** One person disagreeing is enough: a row can be marked both bad and good. */
const matchesChoice = ({ choice, read }: { choice: ReviewChoice; read: RowReview }): boolean => {
  if (choice === "unreviewed") return read.canBeRated && read.entries.length === 0;
  const verdict = choice === "bad" ? "down" : "up";
  return read.entries.some((entry) => entry.verdict === verdict);
};

/** Whether a row shows under the view's review; a row rated since the view was set stays. */
export const isRowInReview = ({
  scope,
  rowIndex,
  targets,
  results,
  targetId,
}: {
  scope?: ReviewScope;
  rowIndex: number;
  targets: TargetConfig[];
  results: EvaluationResults;
  targetId?: string;
}): boolean => {
  if (!scope || scope.review === "any") return true;
  if (scope.pinned.has(rowIndex)) return true;
  const read = readReview({ rowIndex, targets, results, scope, targetId });
  return matchesChoice({ choice: scope.review, read });
};

/**
 * Counts one row under every choice, as the rows each would show with the view's other filters
 * on (`isInStatus`). Returns whether the row shows under the view's own review.
 */
export const countReviewRow = ({
  counts,
  isInStatus,
  scope,
  rowIndex,
  targets,
  results,
  targetId,
}: {
  counts: ReviewCounts;
  isInStatus: boolean;
  scope?: ReviewScope;
  rowIndex: number;
  targets: TargetConfig[];
  results: EvaluationResults;
  targetId?: string;
}): boolean => {
  if (!scope || (scope.review === "any" && scope.index.size === 0)) return true;
  const read = readReview({ rowIndex, targets, results, scope, targetId });
  if (isInStatus) {
    for (const choice of CHOICES) {
      const isPinnedHere = choice === scope.review && scope.pinned.has(rowIndex);
      if (isPinnedHere || matchesChoice({ choice, read })) counts[choice] += 1;
    }
  }
  return (
    scope.review === "any" ||
    scope.pinned.has(rowIndex) ||
    matchesChoice({ choice: scope.review, read })
  );
};

/** What the menu and the summary call the reader's own verdicts. */
export const OWN_REVIEWER_LABEL = "You";

export type Reviewer = { id: string; label: string };

/** People with a verdict in the list, the reader first; a deleted account cannot be picked. */
export const reviewersOf = (entries: readonly FeedbackEntry[]): Reviewer[] => {
  const byId = new Map<string, { label: string; isOwn: boolean }>();
  for (const { author, isOwn } of entries) {
    if (!author) continue;
    const known = byId.get(author.id);
    if (known?.isOwn) continue;
    byId.set(author.id, {
      label: isOwn ? OWN_REVIEWER_LABEL : (author.name ?? "Someone"),
      isOwn,
    });
  }
  return [...byId]
    .toSorted(([, a], [, b]) => Number(b.isOwn) - Number(a.isOwn) || a.label.localeCompare(b.label))
    .map(([id, { label }]) => ({ id, label }));
};

/**
 * The verdicts that sit on a cell of the table, each once. A verdict left on an earlier result
 * (the trace was rerun) matches no cell, so it is neither offered nor counted.
 */
export const feedbackOnTable = ({
  index,
  targets,
  results,
  rowCount,
}: {
  index: FeedbackIndex;
  targets: TargetConfig[];
  results: EvaluationResults;
  rowCount: number;
}): FeedbackEntry[] => {
  if (index.size === 0) return [];
  const found = new Map<string, FeedbackEntry>();
  for (const target of ratedTargets({ targets })) {
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
      const traceId = results.targetMetadata?.[target.id]?.[rowIndex]?.traceId;
      for (const entry of feedbackOfCell({
        index,
        cell: { rowIndex, targetId: target.id, traceId },
      })) {
        found.set(entry.id, entry);
      }
    }
  }
  return [...found.values()];
};

const PHRASE: Record<ReviewChoice, string> = {
  bad: "marked bad",
  good: "marked good",
  unreviewed: "not reviewed",
};

/** The review in words for the summary ("marked bad by Sam"), or nothing while it is off. */
export const reviewPhrase = ({
  view,
  reviewerLabel,
}: {
  view: Pick<ResultsView, "review" | "reviewerId">;
  reviewerLabel?: string;
}): string | undefined => {
  if (view.review === "any") return undefined;
  if (view.reviewerId === undefined) return PHRASE[view.review];
  const by = reviewerLabel === OWN_REVIEWER_LABEL ? "you" : (reviewerLabel ?? "someone");
  return `${PHRASE[view.review]} by ${by}`;
};
