import {
  type DatasetColumns,
  type DatasetRowSort,
  datasetCellText,
} from "@langwatch/dataset-contract";
import { useEffect, useState } from "react";

import {
  accumulateSeenValues,
  cellOf,
  dropFiltersOfMissingColumns,
  type ColumnFilter,
  type SeenValues,
} from "../model/dataset-column-filters.ts";

/** The part of a settled read the filter lifecycle looks at. */
export type SettledRead = {
  columnTypes?: unknown;
  datasetRecords?: { entry: unknown }[];
};

/**
 * The distinct values each column held over the settled reads of one dataset. They grow, so the
 * list of one-click picks does not collapse to the chosen value once the filter is on.
 */
export function useSeenColumnValues({
  enabled,
  datasetId,
  data,
  holdingPreviousData,
}: {
  enabled: boolean;
  datasetId: string | undefined;
  data: SettledRead | null | undefined;
  holdingPreviousData: boolean;
}): SeenValues {
  const [seen, setSeen] = useState<{ datasetId: string | undefined; values: SeenValues }>({
    datasetId,
    values: {},
  });

  useEffect(() => {
    if (!enabled || !data || holdingPreviousData) return;
    const columnTypes = (data.columnTypes ?? []) as DatasetColumns;
    const names = columnTypes.map((column) => column.name);
    const records = (data.datasetRecords ?? []).map((record) =>
      Object.fromEntries(names.map((name) => [name, datasetCellText(cellOf(record.entry, name))])),
    );
    setSeen((previous) => ({
      datasetId,
      values: accumulateSeenValues({
        seen: previous.datasetId === datasetId ? previous.values : {},
        columnNames: names,
        records,
      }),
    }));
  }, [enabled, data, holdingPreviousData, datasetId]);

  return seen.datasetId === datasetId ? seen.values : {};
}

/** A rename, a delete or another tab can leave a filter on a column that is gone: drop it. */
export function useDropFiltersOfMissingColumns({
  enabled,
  data,
  holdingPreviousData,
  hasFailed,
  columnFilters,
  onFiltersChange,
}: {
  enabled: boolean;
  data: SettledRead | null | undefined;
  holdingPreviousData: boolean;
  hasFailed: boolean;
  columnFilters: readonly ColumnFilter[];
  onFiltersChange: (next: ColumnFilter[]) => void;
}): void {
  useEffect(() => {
    if (!enabled || !data || holdingPreviousData || hasFailed) return;
    const names = ((data.columnTypes ?? []) as DatasetColumns).map((column) => column.name);
    const kept = dropFiltersOfMissingColumns({ filters: columnFilters, columnNames: names });
    if (kept.length !== columnFilters.length) onFiltersChange(kept);
  }, [enabled, data, holdingPreviousData, hasFailed, columnFilters, onFiltersChange]);
}

/** The same for the sort: an order on a column that is gone is dropped. */
export function useDropSortOfMissingColumn({
  enabled,
  data,
  holdingPreviousData,
  hasFailed,
  sort,
  onSortChange,
}: {
  enabled: boolean;
  data: SettledRead | null | undefined;
  holdingPreviousData: boolean;
  hasFailed: boolean;
  sort: DatasetRowSort | undefined;
  onSortChange: (next: DatasetRowSort | undefined) => void;
}): void {
  useEffect(() => {
    if (!enabled || !sort) return;
    if (!data || holdingPreviousData || hasFailed) return;
    const names = ((data.columnTypes ?? []) as DatasetColumns).map((column) => column.name);
    if (!names.includes(sort.column)) onSortChange(undefined);
  }, [enabled, data, holdingPreviousData, hasFailed, sort, onSortChange]);
}
