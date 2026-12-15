/**
 * What the review filter reads: the verdicts of the open run, held like the results while a run
 * goes with a view on, and the people who left them.
 */
import { useDeferredValue } from "react";

import { reviewersOf, reviewScopeOf } from "../../model/experiments-v3/results-view-review.ts";
import type { ResultsView } from "../../model/experiments-v3/results-view.ts";
import { EMPTY_FEEDBACK_INDEX } from "../../model/result-feedback.ts";
import { useResultFeedbackHandle } from "../result-feedback-context.ts";
import { useHeldWhile } from "./use-held-while.ts";

export const useReviewScope = ({
  view,
  pinned,
  holdsRows,
}: {
  view: ResultsView;
  pinned: ReadonlySet<number>;
  holdsRows: boolean;
}) => {
  const index = useResultFeedbackHandle()?.index ?? EMPTY_FEEDBACK_INDEX;
  const heldIndex = useHeldWhile({ value: index, freezes: holdsRows });
  const settledIndex = useDeferredValue(index);
  return {
    /** For the rows: live, or held while a run goes. */
    rowsScope: reviewScopeOf({ view, index: heldIndex, pinned }),
    /** For the menu counts, which may trail by a render like the other counts. */
    menuScope: reviewScopeOf({ view, index: holdsRows ? heldIndex : settledIndex, pinned }),
    reviewers: reviewersOf(index),
    hasFeedback: index.size > 0,
  };
};
