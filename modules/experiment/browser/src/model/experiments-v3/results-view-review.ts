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

/** How a category is compared and counted: one name whatever its letter case. */
export const categoryKey = (category: string): string => category.toLowerCase();

/** The key under which rows with no category are counted. */
export const NO_CATEGORY_KEY = "";

/** Rows each category (by `categoryKey`) and No category would show. */
export type CategoryCounts = Record<string, number>;

/** An empty tally with no inherited keys, so a category named "constructor" counts from zero. */
export const emptyCategoryCounts = (): CategoryCounts =>
  Object.assign(Object.create(null) as CategoryCounts, { [NO_CATEGORY_KEY]: 0 });

const CHOICES: ReviewChoice[] = ["bad", "good", "unreviewed"];

/** What the filter reads: the verdicts, the view's own parts and the rows just rated. */
export type ReviewScope = {
  index: FeedbackIndex;
  /** Rows rated since the view was set: they stay, whatever the verdict became. */
  pinned: ReadonlySet<number>;
  status: ResultsStatusFilter;
  review: ReviewFilter;
  reviewerId?: string;
  categories: readonly string[];
  noCategory: boolean;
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
  categories: view.categories,
  noCategory: view.noCategory,
});

type RowReview = {
  entries: readonly FeedbackEntry[];
  /** The categories on the entries read: the person picked's, if one is picked. */
  categories: ReadonlySet<string>;
  canBeRated: boolean;
};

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
  const categories = new Set<string>();
  let canBeRated = false;
  for (const target of ratedTargets({ targets, targetId })) {
    const traceId = results.targetMetadata?.[target.id]?.[rowIndex]?.traceId;
    const cell = { rowIndex, targetId: target.id, traceId };
    for (const entry of feedbackOfCell({ index: scope.index, cell })) {
      if (scope.reviewerId !== undefined && entry.author?.id !== scope.reviewerId) continue;
      entries.push(entry);
      if (entry.category) categories.add(categoryKey(entry.category));
    }
    canBeRated ||= isRatableCell({
      hasOutput: hasOutput(unwrapSingleOutputKey(results.targetOutputs[target.id]?.[rowIndex])),
      hasError: Boolean(results.errors[target.id]?.[rowIndex]),
      isRunning:
        results.executingCells !== undefined &&
        isCellInExecution(results.executingCells, rowIndex, target.id),
    });
  }
  return { entries, categories, canBeRated };
};

/** One person disagreeing is enough: a row can be marked both bad and good. */
const matchesChoice = ({ choice, read }: { choice: ReviewChoice; read: RowReview }): boolean => {
  if (choice === "unreviewed") return read.canBeRated && read.entries.length === 0;
  const verdict = choice === "bad" ? "down" : "up";
  return read.entries.some((entry) => entry.verdict === verdict);
};

/** Whether the row has a result in a chosen category, or none and No category is chosen. */
const matchesCategories = ({ scope, read }: { scope: ReviewScope; read: RowReview }): boolean => {
  if (scope.categories.length === 0 && !scope.noCategory) return true;
  if (scope.noCategory && read.categories.size === 0) return true;
  return scope.categories.some((category) => read.categories.has(categoryKey(category)));
};

/**
 * The row as a choice reads it: for bad or good, only the categories on the entries with that
 * verdict, so a verdict and a category are matched on the same entry.
 */
const readUnder = ({
  choice,
  read,
}: {
  choice: ReviewScope["review"];
  read: RowReview;
}): RowReview => {
  if (choice === "any" || choice === "unreviewed") return read;
  const verdict = choice === "bad" ? "down" : "up";
  const categories = new Set<string>();
  for (const entry of read.entries) {
    if (entry.verdict === verdict && entry.category) categories.add(categoryKey(entry.category));
  }
  return { ...read, categories };
};

/** Whether the row shows under a review choice and the view's categories, read on one entry. */
const matchesBoth = ({
  choice,
  scope,
  read,
}: {
  choice: ReviewScope["review"];
  scope: ReviewScope;
  read: RowReview;
}): boolean =>
  (choice === "any" || matchesChoice({ choice, read })) &&
  matchesCategories({ scope, read: readUnder({ choice, read }) });

const isReviewOff = (scope: ReviewScope): boolean =>
  scope.review === "any" && scope.categories.length === 0 && !scope.noCategory;

/**
 * Whether a row shows under the view's review and categories; a row rated since the view was set
 * stays.
 */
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
  if (!scope || isReviewOff(scope)) return true;
  if (scope.pinned.has(rowIndex)) return true;
  const read = readReview({ rowIndex, targets, results, scope, targetId });
  return matchesBoth({ choice: scope.review, scope, read });
};

/**
 * Counts one row under every choice, as the rows each would show with the view's other filters
 * on (`isInStatus`, and the category for the review, the review for the categories). Returns
 * whether the row shows under the view's own review and categories.
 */
export const countReviewRow = ({
  counts,
  categoryCounts,
  isInStatus,
  scope,
  rowIndex,
  targets,
  results,
  targetId,
}: {
  counts: ReviewCounts;
  categoryCounts?: CategoryCounts;
  isInStatus: boolean;
  scope?: ReviewScope;
  rowIndex: number;
  targets: TargetConfig[];
  results: EvaluationResults;
  targetId?: string;
}): boolean => {
  if (!scope) return true;
  if (isReviewOff(scope) && scope.index.size === 0) {
    // Nothing is rated, so every row has no category: No category still counts them.
    if (isInStatus && categoryCounts)
      categoryCounts[NO_CATEGORY_KEY] = (categoryCounts[NO_CATEGORY_KEY] ?? 0) + 1;
    return true;
  }
  const read = readReview({ rowIndex, targets, results, scope, targetId });
  const isPinned = scope.pinned.has(rowIndex);
  const isInBoth = isPinned || matchesBoth({ choice: scope.review, scope, read });
  const isInReview =
    scope.review === "any" || isPinned || matchesChoice({ choice: scope.review, read });
  if (isInStatus) tallyChoices({ counts, scope, read, isPinned });
  if (isInStatus && isInReview && categoryCounts) {
    tallyCategories({ categoryCounts, read: readUnder({ choice: scope.review, read }) });
  }
  return isInBoth;
};

const tallyChoices = ({
  counts,
  scope,
  read,
  isPinned,
}: {
  counts: ReviewCounts;
  scope: ReviewScope;
  read: RowReview;
  isPinned: boolean;
}) => {
  for (const choice of CHOICES) {
    const isPinnedHere = choice === scope.review && isPinned;
    // The pin keeps the active choice's own row; the others count only what they would show.
    if (isPinnedHere || matchesBoth({ choice, scope, read })) counts[choice] += 1;
  }
};

const tallyCategories = ({
  categoryCounts,
  read,
}: {
  categoryCounts: CategoryCounts;
  read: RowReview;
}) => {
  for (const key of read.categories) categoryCounts[key] = (categoryCounts[key] ?? 0) + 1;
  if (read.categories.size === 0)
    categoryCounts[NO_CATEGORY_KEY] = (categoryCounts[NO_CATEGORY_KEY] ?? 0) + 1;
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

/** The categories in the list, each once whatever its letter case, in the order given. */
export const categoriesOf = (categories: readonly string[]): string[] => {
  const seen = new Set<string>();
  return categories.filter((category) => {
    const key = categoryKey(category);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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

const joinOr = (names: string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;

/** The categories in words for the summary ("in Wrong tone or with no category"), or nothing. */
export const categoryPhrase = ({
  view,
}: {
  view: Pick<ResultsView, "categories" | "noCategory">;
}): string | undefined => {
  const names = view.categories.length > 0 ? [`in ${joinOr(view.categories)}`] : [];
  if (view.noCategory) {
    return view.categories.length > 0 ? `${names[0]} or with no category` : "with no category";
  }
  return names[0];
};
