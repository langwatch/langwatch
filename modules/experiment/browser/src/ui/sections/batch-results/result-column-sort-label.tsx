/**
 * A results column's name as its sort control: a click cycles ascending, descending and off, and
 * the direction shows beside the name while the column sorts the table.
 */
import { ColumnSortLabel } from "@langwatch/design-system/column-header";
import type { ReactNode } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import {
  belongsToColumn,
  nextHeaderSort,
} from "../../../model/batch-evaluation-results.column-filter-draft.ts";
import {
  columnKeyOf,
  describeSort,
  type ResultColumn,
} from "../../../model/batch-evaluation-results.row-view.ts";

export const ResultColumnSortLabel = ({
  label,
  column,
  rowView,
  children,
}: {
  /** The column's name, for the accessible name. */
  label: string;
  column: ResultColumn;
  /** Without a row view, as in a table that cannot sort, the name shows as it is. */
  rowView?: ResultRowViewControls;
  children: ReactNode;
}) => {
  if (!rowView) return children;
  const sort = rowView.view.sort;
  const ownSort = sort && belongsToColumn({ column, other: sort.column }) ? sort : null;
  return (
    <ColumnSortLabel
      direction={ownSort?.direction}
      label={ownSort ? `Sort ${label}: ${describeSort(ownSort)}` : `Sort ${label}`}
      data-testid={`column-sort-${columnKeyOf(column)}`}
      onClick={(e) => {
        e.stopPropagation();
        rowView.setSort(nextHeaderSort({ current: sort, column }));
      }}
    >
      {children}
    </ColumnSortLabel>
  );
};
