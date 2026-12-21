/** How the reader has sorted and filtered the results table; the table and the export share it. */
import { useState } from "react";

import {
  columnKeyOf,
  EMPTY_ROW_VIEW,
  filterKeyOf,
  type ResultColumn,
  type ResultFilter,
  type ResultFilterType,
  type ResultRowView,
  type ResultSort,
} from "../../model/batch-evaluation-results.row-view.ts";

export type ResultRowViewControls = {
  view: ResultRowView;
  setSort: (sort: ResultSort | null) => void;
  /** Sets one filter of a column, replacing that column's filter of the same type. */
  setFilter: (filter: ResultFilter) => void;
  clearFilter: (key: { column: ResultColumn; type: ResultFilterType }) => void;
  clearColumn: (column: ResultColumn) => void;
  /** Drops every filter and keeps the sort. */
  clearFilters: () => void;
  clearAll: () => void;
};

export const useResultRowView = (): ResultRowViewControls => {
  const [view, setView] = useState<ResultRowView>(EMPTY_ROW_VIEW);

  const withoutKey = (filters: ResultFilter[], key: string) =>
    filters.filter((existing) => filterKeyOf(existing) !== key);

  return {
    view,
    setSort: (sort) => setView((prev) => ({ ...prev, sort })),
    setFilter: (filter) =>
      setView((prev) => ({
        ...prev,
        filters: [...withoutKey(prev.filters, filterKeyOf(filter)), filter],
      })),
    clearFilter: (key) =>
      setView((prev) => ({ ...prev, filters: withoutKey(prev.filters, filterKeyOf(key)) })),
    clearColumn: (column) =>
      setView((prev) => ({
        ...prev,
        filters: prev.filters.filter(
          (existing) => columnKeyOf(existing.column) !== columnKeyOf(column),
        ),
        sort: prev.sort && columnKeyOf(prev.sort.column) === columnKeyOf(column) ? null : prev.sort,
      })),
    clearFilters: () => setView((prev) => ({ ...prev, filters: [] })),
    clearAll: () => setView(EMPTY_ROW_VIEW),
  };
};
