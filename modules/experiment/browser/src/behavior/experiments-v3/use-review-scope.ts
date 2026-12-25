/**
 * What the review filter reads: the verdicts of the open run, held like the results while a run
 * goes with a view on, and the people who left them.
 */
import isDeepEqual from "fast-deep-equal";
import { useDeferredValue, useMemo, useState } from "react";

import {
  feedbackOnTable,
  reviewersOf,
  reviewScopeOf,
} from "../../model/experiments-v3/results-view-review.ts";
import type { ResultsView } from "../../model/experiments-v3/results-view.ts";
import type { EvaluationResults, TargetConfig } from "../../model/experiments-v3/types.ts";
import { EMPTY_FEEDBACK_INDEX } from "../../model/result-feedback.ts";
import { useResultFeedbackHandle } from "../result-feedback-context.ts";
import { useHeldWhile } from "./use-held-while.ts";

const NO_CATEGORIES: readonly string[] = [];

export const useReviewScope = ({
  view,
  pinned,
  holdsRows,
  targets,
  results,
  rowCount,
}: {
  view: ResultsView;
  pinned: ReadonlySet<number>;
  holdsRows: boolean;
  targets: TargetConfig[];
  results: EvaluationResults;
  rowCount: number;
}) => {
  const handle = useResultFeedbackHandle();
  const index = handle?.index ?? EMPTY_FEEDBACK_INDEX;
  const heldIndex = useHeldWhile({ value: index, freezes: holdsRows });
  const settledIndex = useDeferredValue(index);
  // Only verdicts on a cell of the table count: one on an earlier result offers nobody.
  const onTable = useMemo(
    () => feedbackOnTable({ index, targets, results, rowCount }),
    [index, targets, results, rowCount],
  );
  // Streamed results rebuild the table's verdicts: the people stay one array while they match.
  const reviewers = reviewersOf(onTable);
  const [stableReviewers, setStableReviewers] = useState(reviewers);
  if (!isDeepEqual(stableReviewers, reviewers)) setStableReviewers(reviewers);
  return {
    /** For the rows: live, or held while a run goes. */
    rowsScope: reviewScopeOf({ view, index: heldIndex, pinned }),
    /** For the menu counts, which may trail by a render like the other counts. */
    menuScope: reviewScopeOf({ view, index: holdsRows ? heldIndex : settledIndex, pinned }),
    reviewers: stableReviewers,
    hasFeedback: onTable.length > 0,
    /** The categories the suggestion chips offer: the ones used in this experiment. */
    categories: handle?.categories ?? NO_CATEGORIES,
  };
};
