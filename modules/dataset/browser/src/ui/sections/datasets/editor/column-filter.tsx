/**
 * Column filters for the dataset editor: the header filter button with its popover form, and the
 * hook that wires them and the chips to the page's read.
 */
import type { DatasetColumns, DatasetRowSort } from "@langwatch/dataset-contract";
import { ColumnFilterButton, ColumnSortButton } from "@langwatch/design-system/column-header";
import { Popover } from "@langwatch/design-system/popover";
import { Spinner } from "@langwatch/design-system/primitives";
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";

import {
  type SettledRead,
  useDropFiltersOfMissingColumns,
  useDropSortOfMissingColumn,
  useSeenColumnValues,
} from "../../../../behavior/use-column-filter-lifecycle.ts";
import {
  canSetColumnFilter,
  offeredValues,
  removeColumnFilter,
  setColumnFilter,
  type ColumnFilter,
} from "../../../../model/dataset-column-filters.ts";
import { columnSortLabel, nextColumnSort } from "../../../../model/dataset-column-sort.ts";
import { ColumnFilterChips } from "./column-filter-chips.tsx";
import { ColumnFilterForm, type FilterFormProps } from "./column-filter-form.tsx";

/** The filter button at the header's right edge: muted while off, coloured while a filter is on. */
function ColumnFilterControl({ onOpen, ...form }: FilterFormProps & { onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <Popover.Root
      open={open}
      initialFocusEl={() => inputRef.current}
      lazyMount
      unmountOnExit
      onOpenChange={({ open: isOpen }) => {
        // The grid's key handler swallows Space and Enter while a cell is selected.
        if (isOpen) onOpen();
        setOpen(isOpen);
      }}
      positioning={{ placement: "bottom-start" }}
    >
      <Popover.Trigger asChild>
        <ColumnFilterButton
          active={!!form.filter}
          label={`Filter ${form.column}`}
          data-testid={`column-filter-${form.column}`}
        />
      </Popover.Trigger>
      <Popover.Content width="280px" padding={3}>
        <ColumnFilterForm {...form} inputRef={inputRef} onDone={() => setOpen(false)} />
      </Popover.Content>
    </Popover.Root>
  );
}

/** The sort button at the header's right edge: muted unless the rows follow this column. */
function ColumnSortControl({
  column,
  sort,
  disabled,
  onSortChange,
}: {
  column: string;
  sort: DatasetRowSort | undefined;
  disabled: boolean;
  onSortChange: (next: DatasetRowSort | undefined) => void;
}) {
  const direction = sort?.column === column ? sort.direction : undefined;
  const label = columnSortLabel({ current: sort, column });
  return (
    <ColumnSortButton
      direction={direction}
      label={label}
      disabled={disabled}
      data-testid={`column-sort-${column}`}
      onClick={() => onSortChange(nextColumnSort({ current: sort, column }))}
    />
  );
}

/**
 * Everything the dataset page's column filters need: the header funnel, the chips, the values
 * seen in rows read so far, and the clean-up when a filtered column is renamed or deleted.
 */
export function useColumnFilterReview({
  enabled,
  datasetId,
  columnFilters,
  onFiltersChange,
  holdingPreviousData,
  hasFailed,
  data,
  hasPendingWrites,
  hiddenColumns,
  setSelectedCell,
  sort,
  onSortChange,
}: {
  enabled: boolean;
  datasetId: string | undefined;
  columnFilters: readonly ColumnFilter[];
  onFiltersChange: (next: ColumnFilter[]) => void;
  holdingPreviousData: boolean;
  hasFailed: boolean;
  data: SettledRead | null | undefined;
  hasPendingWrites: boolean;
  hiddenColumns: readonly string[];
  setSelectedCell: (cell: undefined) => void;
  /** The one-column order the read asks for, set from the same header. */
  sort: DatasetRowSort | undefined;
  onSortChange: (next: DatasetRowSort | undefined) => void;
}): {
  /** For `ColumnFilterProvider`; absent when the tools are off. */
  headerControls: HeaderControls | undefined;
  /** The toolbar's filter chips and Clear filters; absent when the tools are off. */
  reviewBar: { filters: ReactNode; onClearFilters: (() => void) | undefined } | undefined;
} {
  const values = useSeenColumnValues({ enabled, datasetId, data, holdingPreviousData });
  useDropFiltersOfMissingColumns({
    enabled,
    data,
    holdingPreviousData,
    hasFailed,
    columnFilters,
    onFiltersChange,
  });
  useDropSortOfMissingColumn({ enabled, data, holdingPreviousData, hasFailed, sort, onSortChange });

  const columnTypes = ((data?.columnTypes ?? []) as DatasetColumns).map((column) => ({
    name: column.name,
    type: column.type,
  }));
  const offeredFor = useCallback(
    (column: string) => {
      const type = columnTypes.find((candidate) => candidate.name === column)?.type;
      return type ? offeredValues({ seen: values, column, type }) : [];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- columnTypes derives from `data`
    [data, values],
  );
  const apply = (filter: ColumnFilter) =>
    onFiltersChange(setColumnFilter({ filters: columnFilters, filter }));
  const remove = (column: string) =>
    onFiltersChange(removeColumnFilter({ filters: columnFilters, column }));

  if (!enabled) return { headerControls: undefined, reviewBar: undefined };
  return {
    headerControls: {
      columnFilters,
      offeredFor,
      disabled: hasPendingWrites,
      onOpen: () => setSelectedCell(undefined),
      onApply: apply,
      onRemove: remove,
      sort,
      onSortChange,
    },
    reviewBar: {
      filters: (
        <>
          {columnFilters.length > 0 && (
            <ColumnFilterChips
              filters={columnFilters}
              hiddenColumns={hiddenColumns}
              disabled={hasPendingWrites}
              offeredFor={offeredFor}
              onOpen={() => setSelectedCell(undefined)}
              onApply={apply}
              onRemove={remove}
            />
          )}
          {holdingPreviousData && columnFilters.length > 0 && (
            <Spinner size="xs" data-testid="dataset-filter-loading" />
          )}
        </>
      ),
      // Withdrawn while a save is pending: clearing reloads the store and would drop the edit.
      onClearFilters:
        columnFilters.length > 0 && !hasPendingWrites ? () => onFiltersChange([]) : undefined,
    },
  };
}

/** What the header buttons read, passed by context so the header components keep one identity. */
type HeaderControls = {
  columnFilters: readonly ColumnFilter[];
  offeredFor: (column: string) => readonly string[];
  disabled: boolean;
  onOpen: () => void;
  onApply: (filter: ColumnFilter) => void;
  onRemove: (column: string) => void;
  sort: DatasetRowSort | undefined;
  onSortChange: (next: DatasetRowSort | undefined) => void;
};

const HeaderControlsContext = createContext<HeaderControls | undefined>(undefined);

export const ColumnFilterProvider = HeaderControlsContext.Provider;

/** A column header's sort and filter buttons; nothing outside a provider. */
export function ColumnFilterHeaderExtra({ column }: { column: string }) {
  const controls = useContext(HeaderControlsContext);
  if (!controls) return null;
  const filter = controls.columnFilters.find((candidate) => candidate.column === column);
  const isLimitReached = !canSetColumnFilter({ filters: controls.columnFilters, column });
  return (
    <>
      <ColumnSortControl
        column={column}
        sort={controls.sort}
        disabled={controls.disabled}
        onSortChange={(next) => {
          controls.onOpen();
          controls.onSortChange(next);
        }}
      />
      <ColumnFilterControl
        column={column}
        filter={filter}
        offered={controls.offeredFor(column)}
        disabled={controls.disabled}
        isLimitReached={isLimitReached}
        onOpen={controls.onOpen}
        onApply={controls.onApply}
        onRemove={() => controls.onRemove(column)}
      />
    </>
  );
}
