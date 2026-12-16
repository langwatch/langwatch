/**
 * The rows a view keeps, in its order. The results table and the Export menu both read this, so
 * an export holds exactly the rows the table shows, ratings and comparisons included.
 */
import {
  applyRowView,
  type ResultRowView,
  type ViewRow,
  type ViewTargetCell,
  viewReadsRatings,
  withRatings,
} from "./batch-evaluation-results.row-view.ts";
import { type FeedbackIndex, feedbackOfCell, summariseFeedback } from "./result-feedback.ts";

/** A run's row as a selection reads it: its dataset position, cells and traces. */
export type SelectableRow = ViewRow & {
  index: number;
  notInRun?: true;
  targets: Record<string, ViewTargetCell & { traceId?: string | null }>;
};

/** A single run's rows as a view keeps them, with each output's thumbs when the view reads them. */
export const viewRunRows = <R extends SelectableRow>({
  rows,
  view,
  feedback,
}: {
  rows: readonly R[];
  view: ResultRowView | undefined;
  feedback: FeedbackIndex | undefined;
}): R[] => {
  if (!view) return [...rows];
  if (!feedback || !viewReadsRatings(view)) {
    return applyRowView({ items: rows, view, rowsOf: (row) => [row] });
  }
  const rated = withRatings({
    rows,
    ratingOf: ({ row, targetId }) =>
      summariseFeedback(
        feedbackOfCell({
          index: feedback,
          cell: { rowIndex: row.index, targetId, traceId: row.targets[targetId]?.traceId },
        }),
      ),
  });
  return applyRowView({
    items: rows.map((row, position) => ({ row, rated: rated[position] ?? row })),
    view,
    rowsOf: ({ rated: ratedRow }) => [ratedRow],
  }).map(({ row }) => row);
};

/**
 * The dataset positions a comparison keeps, in its order. A position holds one row per run that
 * ran it, and stays when any of those rows matches the view.
 */
export const viewComparisonPositions = ({
  runs,
  view,
}: {
  runs: readonly (readonly SelectableRow[] | null)[];
  view: ResultRowView | undefined;
}): number[] => {
  const rowsAt = (position: number): SelectableRow[] =>
    runs.flatMap((rows) => {
      const row = rows?.[position];
      return row && !row.notInRun ? [row] : [];
    });
  const length = Math.max(0, ...runs.map((rows) => rows?.length ?? 0));
  const positions = Array.from({ length }, (_, position) => position).filter(
    (position) => rowsAt(position).length > 0,
  );
  return view ? applyRowView({ items: positions, view, rowsOf: rowsAt }) : positions;
};
