/** Pure rules for the dataset editor's one-column sort: what a header click asks for next. */
import type { DatasetRowSort } from "@langwatch/dataset-contract";

/** One click cycles a column ascending, descending, then off; another column starts ascending. */
export const nextColumnSort = ({
  current,
  column,
}: {
  current: DatasetRowSort | undefined;
  column: string;
}): DatasetRowSort | undefined => {
  if (current?.column !== column) return { column, direction: "asc" };
  if (current.direction === "asc") return { column, direction: "desc" };
  return undefined;
};

/** The words the sort control says for its column right now. */
export const columnSortLabel = ({
  current,
  column,
}: {
  current: DatasetRowSort | undefined;
  column: string;
}): string => {
  if (current?.column !== column) return `Sort by ${column}`;
  return current.direction === "asc"
    ? `Sorted by ${column}, A to Z. Sort Z to A`
    : `Sorted by ${column}, Z to A. Clear sort`;
};
