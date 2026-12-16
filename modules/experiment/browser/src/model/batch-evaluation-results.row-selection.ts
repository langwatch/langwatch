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
  const rowsAt = comparedRowsAt(runs);
  const length = Math.max(0, ...runs.map((rows) => rows?.length ?? 0));
  const positions = Array.from({ length }, (_, position) => position).filter(
    (position) => rowsAt(position).length > 0,
  );
  if (!view) return positions;
  return applyRowView({ items: positions, view: withoutRatings(view), rowsOf: rowsAt });
};

/** The rows the compared runs hold at one dataset position, in the runs' order. */
const comparedRowsAt =
  (runs: readonly (readonly SelectableRow[] | null)[]) =>
  (position: number): SelectableRow[] =>
    runs.flatMap((rows) => {
      const row = rows?.[position];
      return row && !row.notInRun ? [row] : [];
    });

/** The runs the table compares, or null when fewer than two are compared and one run shows. */
export const comparedRunsOf = <T>(runs: readonly T[] | null | undefined): readonly T[] | null =>
  runs && runs.length > 1 ? runs : null;

/**
 * The view without its rating filters and sort. A comparison has no ratings, so it reads this
 * view; the rating criteria apply again when a single run shows.
 */
export const withoutRatings = (view: ResultRowView): ResultRowView => ({
  ...view,
  sort: view.sort?.column.kind === "rating" ? null : view.sort,
  filters: view.filters.filter((filter) => filter.column.kind !== "rating"),
});

/** The group of rows with no usable value, always listed last. */
export const GROUP_UNSPECIFIED = "Unspecified";

const groupValueOf = (entries: readonly Record<string, unknown>[], groupBy: string): string => {
  for (const entry of entries) {
    const value = entry[groupBy];
    if (value === null || value === undefined || value === "" || typeof value === "object") {
      continue;
    }
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  return GROUP_UNSPECIFIED;
};

const compareGroups = (a: string, b: string): number => {
  if (a === GROUP_UNSPECIFIED) return 1;
  if (b === GROUP_UNSPECIFIED) return -1;
  const left = Number(a);
  const right = Number(b);
  if (!Number.isNaN(left) && !Number.isNaN(right)) return left - right;
  return a.localeCompare(b);
};

/**
 * Items bucketed by a dataset column's value: groups by value (numbers numerically), the
 * unspecified group last, items in their order inside a group. The comparison table draws
 * these groups and the export follows the same order.
 */
export const bucketByGroup = <T>({
  items,
  groupBy,
  entriesOf,
}: {
  items: readonly T[];
  groupBy: string;
  entriesOf: (item: T) => readonly Record<string, unknown>[];
}): { value: string; rows: T[] }[] => {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const value = groupValueOf(entriesOf(item), groupBy);
    const bucket = buckets.get(value);
    if (bucket) bucket.push(item);
    else buckets.set(value, [item]);
  }
  return [...buckets.entries()]
    .map(([value, rows]) => ({ value, rows }))
    .toSorted((a, b) => compareGroups(a.value, b.value));
};

/** Kept comparison positions in the order the table draws them, grouped when it groups. */
export const groupedComparisonPositions = ({
  runs,
  positions,
  groupBy,
}: {
  runs: readonly (readonly SelectableRow[] | null)[];
  positions: number[];
  groupBy: string | null;
}): number[] => {
  if (!groupBy) return positions;
  const rowsAt = comparedRowsAt(runs);
  return bucketByGroup({
    items: positions,
    groupBy,
    entriesOf: (position) => rowsAt(position).map((row) => row.datasetEntry),
  }).flatMap((group) => group.rows);
};
