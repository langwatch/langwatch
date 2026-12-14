/**
 * Column filters for the dataset editor: the header funnel with its popover form, and the chips
 * that say what is on. Apply is explicit, because each change scans the whole dataset.
 */
import { DATASET_COLUMN_FILTER_VALUE_MAX, type DatasetColumns } from "@langwatch/dataset-contract";
import { Popover } from "@langwatch/design-system/popover";
import {
  Box,
  Button,
  HStack,
  IconButton,
  Input,
  Spinner,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import type { TableToolbarProps } from "@langwatch/design-system/table-toolbar";
import { Filter, X } from "lucide-react";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  accumulateSeenValues,
  cellText,
  columnFilterLabel,
  dropFiltersOfMissingColumns,
  offeredValues,
  removeColumnFilter,
  setColumnFilter,
  type ColumnFilter,
  type SeenValues,
} from "../../../../model/dataset-column-filters.ts";
import {
  CLEAR_FILTERS_LABEL,
  EMPTY_VALUE_LABEL,
  FILTER_FAILED_MESSAGE,
  NO_FILTER_MATCHES_MESSAGE,
  noSearchMatchesMessage,
  SEEN_VALUES_HEADING,
  searchFailedMessage,
  selectedOnThisPageLabel,
} from "../../../../model/dataset-editor-copy.ts";
import { HiddenColumnsNote } from "./hidden-columns-note.tsx";

type FilterFormProps = {
  column: string;
  filter: ColumnFilter | undefined;
  /** One-click values from rows read so far; none for a free-text column. */
  offered: readonly string[];
  disabled: boolean;
  onApply: (filter: ColumnFilter) => void;
  onRemove: () => void;
};

function ColumnFilterForm({
  column,
  filter,
  offered,
  disabled,
  onApply,
  onRemove,
  onDone,
  inputRef,
}: FilterFormProps & { onDone: () => void; inputRef?: Ref<HTMLInputElement> }) {
  const [text, setText] = useState(filter?.operator === "contains" ? filter.value : "");
  const apply = (next: ColumnFilter) => {
    onApply(next);
    onDone();
  };
  const isActive = (value: string) => filter?.operator === "is" && filter.value === value;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    // An exact-value filter reopened with a blank box stays; Remove filter is the way out.
    if (filter?.operator === "is" && text.trim() === "") {
      onDone();
      return;
    }
    apply({ column, operator: "contains", value: text });
  };

  return (
    <VStack align="stretch" gap={2} as="form" onSubmit={submit}>
      <Text textStyle="label">{column}</Text>
      <HStack gap={1}>
        <Input
          ref={inputRef}
          size="sm"
          aria-label={`${column} contains`}
          placeholder="Contains"
          maxLength={DATASET_COLUMN_FILTER_VALUE_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button type="submit" size="sm" disabled={disabled}>
          Apply
        </Button>
      </HStack>
      {offered.length > 0 && (
        <VStack align="stretch" gap={1}>
          <Text textStyle="caption" color="fg.muted">
            {SEEN_VALUES_HEADING}
          </Text>
          <HStack gap={1} wrap="wrap">
            {offered.map((value) => (
              <Button
                key={value}
                type="button"
                size="xs"
                variant={isActive(value) ? "solid" : "outline"}
                aria-pressed={isActive(value)}
                disabled={disabled}
                onClick={() => apply({ column, operator: "is", value })}
              >
                {value === "" ? EMPTY_VALUE_LABEL : value}
              </Button>
            ))}
          </HStack>
        </VStack>
      )}
      {filter && (
        <Button
          type="button"
          size="xs"
          variant="plain"
          alignSelf="start"
          disabled={disabled}
          onClick={() => {
            onRemove();
            onDone();
          }}
        >
          Remove filter
        </Button>
      )}
    </VStack>
  );
}

/** The funnel after a column's name: muted while off, coloured while a filter is on. */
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
        <IconButton
          size="2xs"
          variant="ghost"
          flexShrink={0}
          color={form.filter ? "blue.fg" : "fg.subtle"}
          aria-label={`Filter ${form.column}`}
          data-testid={`column-filter-${form.column}`}
        >
          <Filter size={12} />
        </IconButton>
      </Popover.Trigger>
      <Popover.Content width="280px" padding={3}>
        <ColumnFilterForm {...form} inputRef={inputRef} onDone={() => setOpen(false)} />
      </Popover.Content>
    </Popover.Root>
  );
}

/** One chip per filter: the text reopens the form, the cross removes it. */
function ColumnFilterChips({
  filters,
  hiddenColumns,
  disabled,
  offeredFor,
  onOpen,
  onApply,
  onRemove,
}: {
  filters: readonly ColumnFilter[];
  hiddenColumns: readonly string[];
  disabled: boolean;
  offeredFor: (column: string) => readonly string[];
  onOpen: () => void;
  onApply: (filter: ColumnFilter) => void;
  onRemove: (column: string) => void;
}) {
  return (
    <HStack gap={1} wrap="wrap" data-testid="dataset-column-filters">
      {filters.map((filter) => (
        <FilterChip
          key={filter.column}
          filter={filter}
          isHidden={hiddenColumns.includes(filter.column)}
          disabled={disabled}
          offered={offeredFor(filter.column)}
          onOpen={onOpen}
          onApply={onApply}
          onRemove={() => onRemove(filter.column)}
        />
      ))}
    </HStack>
  );
}

function FilterChip({
  filter,
  isHidden,
  disabled,
  offered,
  onOpen,
  onApply,
  onRemove,
}: {
  filter: ColumnFilter;
  isHidden: boolean;
  disabled: boolean;
  offered: readonly string[];
  onOpen: () => void;
  onApply: (filter: ColumnFilter) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const label = columnFilterLabel({ filter, isHidden });
  return (
    <Box
      display="inline-flex"
      alignItems="center"
      maxWidth="min(320px, 100%)"
      minWidth={0}
      borderWidth="1px"
      borderColor="border.emphasized"
      borderRadius="full"
      bg="bg.subtle"
      textStyle="caption"
      data-testid="dataset-column-filter-chip"
    >
      <Popover.Root
        open={open}
        initialFocusEl={() => inputRef.current}
        lazyMount
        unmountOnExit
        onOpenChange={({ open: isOpen }) => {
          if (isOpen) onOpen();
          setOpen(isOpen);
        }}
        positioning={{ placement: "bottom-start" }}
      >
        <Popover.Trigger asChild>
          <Button
            type="button"
            size="2xs"
            variant="plain"
            paddingX={2}
            aria-label={`Edit filter ${label}`}
            title={label}
            minWidth={0}
            flexShrink={1}
          >
            <Text truncate>{label}</Text>
          </Button>
        </Popover.Trigger>
        <Popover.Content width="280px" padding={3}>
          <ColumnFilterForm
            column={filter.column}
            filter={filter}
            offered={offered}
            disabled={disabled}
            onApply={onApply}
            onRemove={onRemove}
            inputRef={inputRef}
            onDone={() => setOpen(false)}
          />
        </Popover.Content>
      </Popover.Root>
      <IconButton
        size="2xs"
        variant="ghost"
        aria-label={`Remove filter ${label}`}
        flexShrink={0}
        disabled={disabled}
        onClick={onRemove}
      >
        <X size={12} />
      </IconButton>
    </Box>
  );
}

type SettledRead = {
  columnTypes?: unknown;
  datasetRecords?: { entry: unknown }[];
};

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
}): {
  /** For `ColumnFilterProvider`; absent when the tools are off. */
  headerControls: HeaderControls | undefined;
  /** The toolbar's filter chips and Clear filters; absent when the tools are off. */
  reviewBar: { filters: ReactNode; onClearFilters: (() => void) | undefined } | undefined;
} {
  const [seen, setSeen] = useState<{ datasetId: string | undefined; values: SeenValues }>({
    datasetId,
    values: {},
  });

  // Seen values grow over settled reads of this dataset, so the list does not collapse to the
  // chosen value once the filter is on.
  useEffect(() => {
    if (!enabled || !data || holdingPreviousData) return;
    const columnTypes = (data.columnTypes ?? []) as DatasetColumns;
    const names = columnTypes.map((column) => column.name);
    const records = (data.datasetRecords ?? []).map((record) =>
      Object.fromEntries(
        names.map((name) => [
          name,
          cellText(((record.entry ?? {}) as Record<string, unknown>)[name]),
        ]),
      ),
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

  // A rename, a delete or another tab can leave a filter on a column that is gone.
  useEffect(() => {
    if (!enabled || !data || holdingPreviousData || hasFailed) return;
    const names = ((data.columnTypes ?? []) as DatasetColumns).map((column) => column.name);
    const kept = dropFiltersOfMissingColumns({ filters: columnFilters, columnNames: names });
    if (kept.length !== columnFilters.length) onFiltersChange(kept);
  }, [enabled, data, holdingPreviousData, hasFailed, columnFilters, onFiltersChange]);

  const columnTypes = ((data?.columnTypes ?? []) as DatasetColumns).map((column) => ({
    name: column.name,
    type: column.type,
  }));
  const values = seen.datasetId === datasetId ? seen.values : {};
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

/** What the header funnels read, passed by context so the header components keep one identity. */
type HeaderControls = {
  columnFilters: readonly ColumnFilter[];
  offeredFor: (column: string) => readonly string[];
  disabled: boolean;
  onOpen: () => void;
  onApply: (filter: ColumnFilter) => void;
  onRemove: (column: string) => void;
};

const HeaderControlsContext = createContext<HeaderControls | undefined>(undefined);

export const ColumnFilterProvider = HeaderControlsContext.Provider;

/** The funnel after a column's name; nothing outside a provider. */
export function ColumnFilterHeaderExtra({ column }: { column: string }) {
  const controls = useContext(HeaderControlsContext);
  if (!controls) return null;
  return (
    <ColumnFilterControl
      column={column}
      filter={controls.columnFilters.find((filter) => filter.column === column)}
      offered={controls.offeredFor(column)}
      disabled={controls.disabled}
      onOpen={controls.onOpen}
      onApply={controls.onApply}
      onRemove={() => controls.onRemove(column)}
    />
  );
}

/**
 * What a search that owns the grid says when its answer is not rows: that the search failed,
 * or, once the read settles, that nothing matched. The grid alone would read as an empty dataset.
 */
export function SearchNotices({
  activeSearch,
  hasColumnFilters,
  onClearFilters,
  clearDisabled,
  hasSearchFailed,
  isSettled,
  rowCount,
}: {
  activeSearch: string | undefined;
  hasColumnFilters: boolean;
  onClearFilters: () => void;
  clearDisabled: boolean;
  hasSearchFailed: boolean;
  isSettled: boolean;
  rowCount: number;
}) {
  if (!activeSearch && !hasColumnFilters) return null;
  if (hasColumnFilters) {
    if (!hasSearchFailed && (!isSettled || rowCount > 0)) return null;
    return (
      <HStack gap={2} paddingX={3} paddingY={4} data-testid="dataset-filter-notice">
        <Text textStyle="bodySm" color="fg.muted">
          {hasSearchFailed ? FILTER_FAILED_MESSAGE : NO_FILTER_MATCHES_MESSAGE}
        </Text>
        <Button size="xs" variant="plain" disabled={clearDisabled} onClick={onClearFilters}>
          {CLEAR_FILTERS_LABEL}
        </Button>
      </HStack>
    );
  }
  if (!activeSearch) return null;
  if (hasSearchFailed) {
    return (
      <Text
        textStyle="bodySm"
        color="fg.muted"
        paddingX={3}
        paddingY={4}
        data-testid="dataset-search-failed"
      >
        {searchFailedMessage(activeSearch)}
      </Text>
    );
  }
  if (!isSettled || rowCount > 0) return null;
  return (
    <Text
      textStyle="bodySm"
      color="fg.muted"
      paddingX={3}
      paddingY={4}
      data-testid="dataset-search-empty"
    >
      {noSearchMatchesMessage(activeSearch)}
    </Text>
  );
}

/** The filter bar plus the Columns menu and its hidden-count note. */
export function reviewBarOf({
  filterBar,
  picker,
  hiddenCount,
  onShowAll,
}: {
  filterBar: Pick<TableToolbarProps, "filters" | "onClearFilters"> | undefined;
  picker: TableToolbarProps["columns"];
  hiddenCount: number;
  onShowAll: () => void;
}): Pick<TableToolbarProps, "filters" | "onClearFilters" | "columns" | "actions"> | undefined {
  if (!filterBar) return undefined;
  return {
    ...filterBar,
    columns: picker,
    actions: <HiddenColumnsNote count={hiddenCount} onShowAll={onShowAll} />,
  };
}

/** A selection only reaches the page on screen; say so once the dataset spans pages. */
export function selectionScopeLabel({
  hasReviewTools,
  totalRecordCount,
  pageSize,
}: {
  hasReviewTools: boolean;
  totalRecordCount: number;
  pageSize: number;
}): ((count: number) => string) | undefined {
  return hasReviewTools && totalRecordCount > pageSize ? selectedOnThisPageLabel : undefined;
}
