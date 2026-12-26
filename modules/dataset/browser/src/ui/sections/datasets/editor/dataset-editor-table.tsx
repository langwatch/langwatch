/**
 * Standalone spreadsheet editor for one dataset. Two modes: saved
 * (`datasetId`, autosaves through `useDatasetRecordSync`) or in-memory
 * (`inMemoryDataset` + `onUpdateDataset`, caller owns the data).
 */

import { showErrorToast } from "@langwatch/browser-host/errors";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { downloadCsv } from "@langwatch/csv/download";
import { datasetClient } from "@langwatch/dataset-client";
import {
  convertRowsToColumnTypes,
  type DatasetColumns,
  type DatasetRecordEntry,
  type DatasetRowSort,
  datasetCellText,
  type InMemoryDataset,
} from "@langwatch/dataset-contract";
import { RawCheckbox as Checkbox } from "@langwatch/design-system/checkbox";
import { ColumnHeader } from "@langwatch/design-system/column-header";
import { ColumnTypeIcon } from "@langwatch/design-system/column-type-icon";
import { getImageUrl } from "@langwatch/design-system/external-image";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Pagination } from "@langwatch/design-system/pagination";
import {
  Box,
  Button,
  Heading,
  HStack,
  IconButton,
  Spacer,
  Spinner,
  Text,
  useDisclosure,
  VStack,
} from "@langwatch/design-system/primitives";
import { SearchInput } from "@langwatch/design-system/search-input";
import { SelectionActionBar } from "@langwatch/design-system/selection-action-bar";
import { TableToolbar, type TableToolbarProps } from "@langwatch/design-system/table-toolbar";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { keepPreviousData } from "@tanstack/react-query";
import {
  type CellContext,
  type ColumnDef,
  type Header,
  type HeaderContext,
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Check, Download, Edit2, Maximize2, Plus, Trash2, Upload, X } from "react-feather";
import { useDebounce } from "use-debounce";
import { useStore } from "zustand";

import { useDatasetRecordSync } from "../../../../behavior/datasets/editor/use-dataset-record-sync.ts";
import {
  CHECKBOX_WIDTH_PX,
  useRowPanel,
  useShownRead,
} from "../../../../behavior/datasets/editor/use-open-row.ts";
import {
  createDatasetEditorStore,
  type EditorColumn,
  type EditorRecord,
  rekeyEditorRecords,
} from "../../../../behavior/use-dataset-editor-store.ts";
import { useColumnVisibility } from "../../../../behavior/use-hidden-dataset-columns.ts";
import { useTableKeyboardNavigation } from "../../../../behavior/use-table-keyboard-navigation.ts";
import { cellOf, type ColumnFilter } from "../../../../model/dataset-column-filters.ts";
import {
  formatSearchRecordCount,
  rowPanelTitle,
  plainRecordCount,
  selectionScopeLabel,
} from "../../../../model/dataset-editor-copy.ts";
import {
  type AutosaveState,
  type DatasetAttachmentSlot,
  type DatasetTableContextValue,
  DatasetTableProvider,
  type DatasetTableRowData,
} from "../../../../model/dataset-table-context.tsx";
import { datasetTableCss } from "../../../../model/dataset-table-styles.ts";
import { VirtualizedTableBody } from "../../../blocks/virtualized-table-body.tsx";
import { AttachmentCell } from "../../attachment-cell.tsx";
import { StoredObjectImage } from "../../stored-object/stored-object-image.tsx";
import { AddOrEditDatasetDrawer } from "../add-or-edit-dataset-drawer.tsx";
import { AddRowsFromCSVModal } from "../add-rows-from-csv-modal.tsx";
import {
  ColumnFilterHeaderExtra,
  ColumnFilterProvider,
  useColumnFilterReview,
} from "./column-filter.tsx";
import { DatasetRowPanel, rowPanelTotal } from "./dataset-row-panel.tsx";
import { HiddenColumnsNote } from "./hidden-columns-note.tsx";
import { SearchNotices } from "./search-notices.tsx";

/**
 * Imperative surface for external writers that stream changes into the
 * table (the wizard's AI dataset generation). Rows changed through the
 * controller are display-synced only; the caller owns persistence.
 */
export type DatasetEditorController = {
  addRow: (record: EditorRecord) => void;
  updateRow: (record: EditorRecord) => void;
  removeRow: (recordId: string) => void;
  getColumns: () => EditorColumn[];
};

/** Below this a column's name and values stop being readable, so the grid scrolls sideways. */
const MIN_COLUMN_WIDTH_PX = 160;
/** The grid's id, so the selection bar can return focus to its select-all box. */
const GRID_ID = "dataset-editor-grid";
const MAX_ROWS_WITHOUT_VIRTUALIZATION = 100;
/** Records per page for the saved-dataset editor (classic page N of M). One
 *  page comfortably fits the virtualized viewport while keeping each read
 *  bounded — an s3_jsonl page touches only the chunks overlapping the window. */
const DATASET_EDITOR_PAGE_SIZE = 50;

const renderAttachment = (slot: DatasetAttachmentSlot): ReactNode => <AttachmentCell {...slot} />;

const renderImage = (value: string): ReactNode | null => {
  const imageUrl = getImageUrl(value);
  if (!imageUrl) {
    return null;
  }

  return (
    <StoredObjectImage
      src={imageUrl}
      minWidth="24px"
      minHeight="24px"
      maxHeight="80px"
      maxWidth="100%"
      expandable
    />
  );
};

const toEditorColumns = (columnTypes: DatasetColumns): EditorColumn[] =>
  columnTypes.map((col, index) => ({
    id: `${col.name}_${index}`,
    name: col.name,
    type: col.type,
  }));

const toEditorRecords = (
  datasetRecords: DatasetRecordEntry[],
  columnTypes: DatasetColumns,
): EditorRecord[] =>
  datasetRecords.map((record) => ({
    id: record.id,
    ...Object.fromEntries(
      columnTypes.map((col) => [col.name, datasetCellText(cellOf(record, col.name))]),
    ),
  }));

function EditorTableHeading({
  datasetName,
  title,
}: {
  datasetName?: string;
  title?: React.ReactNode;
}) {
  if (title === undefined && datasetName) {
    return (
      <PageLayout.Heading data-testid="dataset-title" title={datasetName} truncate minWidth={0}>
        {datasetName}
      </PageLayout.Heading>
    );
  }
  if (typeof title === "string") return <Heading size="sm">{title}</Heading>;

  return <>{title}</>;
}

/** A search or a sort the server refused: the rows on screen were never read that way. */
function isNarrowedReadRefused({
  isSearching,
  sort,
  error,
}: {
  isSearching: boolean;
  sort: DatasetRowSort | undefined;
  error: unknown;
}): boolean {
  if (!error) return false;
  return isSearching || sort !== undefined;
}

function displayedRowCount({
  hasSearchFailed,
  showAddRow,
  rowCount,
}: {
  hasSearchFailed: boolean;
  showAddRow: boolean;
  rowCount: number;
}): number {
  if (hasSearchFailed) return 0;
  if (showAddRow) return Math.max(rowCount + 1, 3);
  return rowCount;
}

function editorColumnTypes({
  databaseColumns,
  inMemoryColumns,
  isDatabase,
}: {
  databaseColumns: unknown;
  inMemoryColumns: DatasetColumns | undefined;
  isDatabase: boolean;
}): DatasetColumns {
  if (isDatabase) return (databaseColumns ?? []) as DatasetColumns;
  return inMemoryColumns ?? [];
}

function rowCountLabel({
  isSearching,
  isMatchCountKnown,
  totalRecordCount,
  unsearchedRecordCount,
}: {
  isSearching: boolean;
  isMatchCountKnown: boolean;
  totalRecordCount: number;
  unsearchedRecordCount: number | undefined;
}): string {
  if (!isSearching) return plainRecordCount(totalRecordCount);
  if (isMatchCountKnown) {
    return formatSearchRecordCount({ matched: totalRecordCount, total: unsearchedRecordCount });
  }
  if (unsearchedRecordCount === undefined) return "";
  return plainRecordCount(unsearchedRecordCount);
}

/**
 * One page of a saved dataset (classic page N of M), narrowed by the debounced row search: the
 * read, its error report, the per-dataset reset and the page clamp. In-memory mode reads nothing.
 */
function useEditorDatasetPage({
  datasetId,
  readEnabled,
  project,
}: {
  datasetId: string | undefined;
  readEnabled: boolean;
  project: ReturnType<typeof useOrganizationTeamProject>["project"];
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DATASET_EDITOR_PAGE_SIZE);
  const [columnFilters, setColumnFilters] = useState<ColumnFilter[]>([]);
  const [sort, setSort] = useState<DatasetRowSort | undefined>(undefined);

  // Row search via paged read; saved datasets only (in-memory selection by position).
  const [searchInput, setSearchInput] = useState("");
  // The term is debounced TOGETHER with the dataset it was typed against — a
  // bare-string debounce would leave the previous dataset's term live for
  // 300ms after switching, long enough to fetch the new dataset narrowed by
  // a word never typed against it.
  const searchScope = useMemo(() => ({ datasetId, text: searchInput }), [datasetId, searchInput]);
  const [debouncedSearch] = useDebounce(searchScope, 300);
  const activeSearch =
    datasetId && debouncedSearch.datasetId === datasetId
      ? debouncedSearch.text.trim() || undefined
      : undefined;
  // Filters apply at once (no debounce), but never to a dataset they were not set on.
  const hasColumnFilters = columnFilters.length > 0;
  const isSearching = !!activeSearch || hasColumnFilters;
  // Whether a search OWNS the grid: settled, or typed but not yet debounced.
  // `isSearching` alone is the wrong gate for withdrawing ways to add a row —
  // it trails the box by 300ms, long enough to offer a row search is about to
  // remove. RESULTS still gate on `isSearching`: nothing to say until it runs.
  const hasSearchTakenTheGrid = !!datasetId && (!!searchInput.trim() || isSearching);

  // Where the user was before the search started, so clearing it puts them back
  // rather than on page 1 — see `onSearchChange` below, which maintains it.
  const pageBeforeSearch = useRef<number | undefined>(undefined);
  // The dataset's own total, remembered from its last unsearched read — see the
  // count derivation below, which maintains it.
  const unsearchedRecordCount = useRef<number | undefined>(undefined);

  // Reset search/page/count per dataset during render (not effect) to avoid stale values.
  const [openDatasetId, setOpenDatasetId] = useState(datasetId);
  const datasetChanged = openDatasetId !== datasetId;
  if (datasetChanged) {
    setOpenDatasetId(datasetId);
    setSearchInput("");
    setColumnFilters([]);
    setSort(undefined);
    setPage(1);
    pageBeforeSearch.current = undefined;
    unsearchedRecordCount.current = undefined;
  }
  // The state reset above only lands on the re-render React schedules; the
  // query below reads its arguments from THIS render, which still holds the
  // previous dataset's page. Derive what to ask for so the new dataset is never
  // requested at a page that belonged to another one. (`activeSearch` needs no
  // equivalent — it is already gated on the term belonging to this dataset.)
  const requestedPage = datasetChanged ? 1 : page;
  const requestedFilters = datasetChanged ? [] : columnFilters;
  const requestedSort = datasetChanged ? undefined : sort;

  const databaseDataset = datasetClient.datasetRecord.listPaginated.useQuery(
    {
      projectId: project?.id ?? "",
      datasetId: datasetId ?? "",
      page: requestedPage,
      limit: pageSize,
      search: activeSearch,
      // Sent only when set, so an unfiltered read keeps its query key.
      ...(requestedFilters.length > 0 ? { columnFilters: requestedFilters } : {}),
      ...(requestedSort ? { sort: requestedSort } : {}),
    },
    {
      // Gated on `readEnabled` so a still-preparing/failed dataset is never read
      // (listPaginated throws DatasetNotReadyError otherwise).
      enabled: !!project && !!datasetId && readEnabled,
      refetchOnWindowFocus: false,
      // Hold the previous page's result while the next page loads, so a page
      // switch doesn't blank the grid (and doesn't momentarily drop the page
      // count, which would otherwise bounce navigation back to page 1).
      placeholderData: keepPreviousData,
      // A background refetch (e.g. on reconnect) would reload the store via
      // setData and drop an unsaved local edit on the current page — page
      // navigation is gated on pending writes, but an automatic refetch is not,
      // so disable it.
      refetchOnReconnect: false,
      // staleTime 0: returning to a previously-viewed page refetches in the
      // background so a cell edited then navigated-away-from shows its saved
      // value on return (the edit is persisted per-record, not into this cache).
      staleTime: 0,
    },
  );

  const databaseDatasetError = databaseDataset.error;
  useEffect(() => {
    if (!databaseDatasetError) return;
    showErrorToast({
      error: databaseDatasetError,
      fallbackTitle: "Couldn't load dataset",
    });
  }, [databaseDatasetError]);

  // Page count is derived from count/pageSize (not the server's totalPages) so
  // it's correct the instant rows-per-page changes, and floors at 1 so an
  // empty dataset never asks for page 0. currentPage is clamped to it.
  const serverRecordCount = datasetId ? databaseDataset.data?.count : undefined;

  // During search, count is matches; remember unsearched total; avoid placeholder data on switches.
  const holdingPreviousData = databaseDataset.isPlaceholderData;
  // Only ever remembered from a SETTLED read of the dataset being shown. Held
  // over from a placeholder, the number belongs to whichever dataset was open
  // before, and a later search would report "3 of 679" about a dataset with 3
  // rows in it — a total the user has no way to recognise as the wrong one.
  if (!isSearching && !holdingPreviousData && serverRecordCount != null) {
    unsearchedRecordCount.current = serverRecordCount;
  }

  const pageCount = Math.max(1, Math.ceil((serverRecordCount ?? 0) / pageSize));
  const currentPage = Math.min(page, pageCount);
  const isLastPage = currentPage >= pageCount;
  // Snap page back into range; guard against search settling to avoid bouncing to page 1.
  const isSearchSettling = (searchInput.trim() || undefined) !== activeSearch;
  useEffect(() => {
    if (serverRecordCount == null || holdingPreviousData || isSearchSettling) return;
    const count = Math.max(1, Math.ceil(serverRecordCount / pageSize));
    if (page > count) setPage(count);
  }, [serverRecordCount, pageSize, page, holdingPreviousData, isSearchSettling]);

  return {
    activeSearch,
    columnFilters,
    setColumnFilters,
    hasColumnFilters,
    isSearching,
    currentPage,
    databaseDataset,
    databaseDatasetError,
    hasSearchTakenTheGrid,
    holdingPreviousData,
    isLastPage,
    page,
    pageBeforeSearch,
    pageSize,
    searchInput,
    serverRecordCount,
    setPage,
    setPageSize,
    setSearchInput,
    sort,
    setSort,
    unsearchedRecordCount,
  };
}

/** A saved read's rows as the editor holds them: entries flattened under their ids. */
function savedEditorData(read: {
  columnTypes?: unknown;
  datasetRecords?: { id: string; entry: unknown }[];
}): { columns: EditorColumn[]; records: EditorRecord[] } {
  const columnTypes = (read.columnTypes ?? []) as DatasetColumns;
  const entries = (read.datasetRecords ?? []).map((record) => ({
    id: record.id,
    ...(record.entry as Record<string, unknown>),
  }));
  return { columns: toEditorColumns(columnTypes), records: toEditorRecords(entries, columnTypes) };
}

/**
 * What to load into the store: a settled page of a saved dataset, or an in-memory dataset once
 * (the editor owns that working copy afterwards). `false` means there is nothing to load.
 */
function editorDataToLoad({
  datasetId,
  page,
  inMemoryDataset,
}: {
  datasetId: string | undefined;
  page:
    | { columnTypes?: unknown; datasetRecords?: { id: string; entry: unknown }[] }
    | null
    | undefined;
  inMemoryDataset: InMemoryDataset | undefined;
}): { columns: EditorColumn[]; records: EditorRecord[]; dbDatasetId: string | undefined } | false {
  if (datasetId) return page ? { ...savedEditorData(page), dbDatasetId: datasetId } : false;
  if (!inMemoryDataset) return false;
  return {
    columns: toEditorColumns(inMemoryDataset.columnTypes),
    records: toEditorRecords(inMemoryDataset.datasetRecords, inMemoryDataset.columnTypes),
    dbDatasetId: undefined,
  };
}

/**
 * Saved columns take effect: a saved dataset is re-read and the host told; an in-memory one is
 * re-keyed onto the new columns, its propagation meta refreshed BEFORE setData so the update
 * the store emits upward carries the new name.
 */
function applySavedColumns({
  updated,
  datasetId,
  refetch,
  onColumnsChanged,
  store,
  inMemoryMetaRef,
  inMemoryDatasetId,
}: {
  updated: { name: string; columnTypes: DatasetColumns };
  datasetId: string | undefined;
  refetch: () => void;
  onColumnsChanged: ((columnTypes: DatasetColumns) => void) | undefined;
  store: ReturnType<typeof createDatasetEditorStore>;
  inMemoryMetaRef: { current: { datasetId: string | undefined; name: string | undefined } };
  inMemoryDatasetId: string | undefined;
}): void {
  if (datasetId) {
    refetch();
    onColumnsChanged?.(updated.columnTypes);
    return;
  }
  const state = store.getState();
  const records = rekeyEditorRecords(state.records, state.columns, updated.columnTypes);
  inMemoryMetaRef.current = { datasetId: inMemoryDatasetId, name: updated.name };
  state.setData({ columns: toEditorColumns(updated.columnTypes), records, dbDatasetId: undefined });
}

/**
 * What a CSV download exports: the WHOLE saved dataset (the store only holds one page), or the
 * in-memory copy as held. `false` when the saved read failed and the reader was told.
 */
async function exportedEditorData({
  datasetId,
  held,
  fetchWhole,
}: {
  datasetId: string | undefined;
  held: { columns: EditorColumn[]; records: EditorRecord[] };
  fetchWhole: (
    datasetId: string,
  ) => Promise<{ columnTypes?: unknown; datasetRecords?: { id: string; entry: unknown }[] }>;
}): Promise<{ columns: EditorColumn[]; records: EditorRecord[] } | false> {
  if (!datasetId) return held;
  try {
    return savedEditorData(await fetchWhole(datasetId));
  } catch (error) {
    showErrorToast({ error, fallbackTitle: "Couldn't download dataset" });
    return false;
  }
}

/** Embedded in a dialog the editor fills it; standalone, the grid is capped to the viewport. */
function editorLayout(isEmbedded: boolean) {
  return isEmbedded
    ? { height: "full", gridFlex: 1, gridMaxHeight: undefined }
    : { height: undefined, gridFlex: undefined, gridMaxHeight: "calc(100vh - 250px)" };
}

/** Saves the exported rows as `<dataset name>.csv`, or `draft_dataset.csv` for an unnamed draft. */
function downloadEditorCsv({
  columns,
  records,
  datasetName,
}: {
  columns: EditorColumn[];
  records: EditorRecord[];
  datasetName: string | null | undefined;
}): void {
  downloadCsv({
    fields: columns.map((col) => col.name),
    rows: records.map((record) => columns.map((col) => record[col.name] ?? "")),
    fileName: `${datasetName?.toLowerCase().replace(/ /g, "_") ?? "draft_dataset"}.csv`,
  });
}

/** The nearest ancestor that scrolls, which the row virtualizer measures against. */
function scrollContainerOf(element: HTMLElement | null): HTMLElement | null {
  let parent = element?.parentElement ?? null;
  while (parent) {
    const style = window.getComputedStyle(parent);
    if (style.overflow === "auto" || style.overflowY === "auto") return parent;
    parent = parent.parentElement;
  }
  return null;
}

/**
 * One stable component for every data column header. An inline arrow per rebuild would remount
 * the header, and an open filter form with it, whenever the columns are rebuilt.
 */
function DataColumnHeader({ column }: HeaderContext<DatasetTableRowData, unknown>) {
  const { columnName = "", dataType, hasFilterControl } = column.columnDef.meta ?? {};
  return (
    <ColumnHeader
      controls={hasFilterControl ? <ColumnFilterHeaderExtra column={columnName} /> : undefined}
    >
      <Box as="span" display="inline-flex" flexShrink={0}>
        <ColumnTypeIcon type={dataType ?? "string"} />
      </Box>
      <Text textStyle="label" truncate minWidth={0}>
        {columnName}
      </Text>
    </ColumnHeader>
  );
}

/** Stable like DataColumnHeader: rebuilt per tick, the box would remount and lose focus. */
function SelectAllHeader({ column }: HeaderContext<DatasetTableRowData, unknown>) {
  const { rowSelection } = column.columnDef.meta ?? {};
  return (
    <Checkbox.Root
      size="sm"
      top="1px"
      aria-label="Select all rows"
      checked={rowSelection?.allSelected ?? false}
      onCheckedChange={() => rowSelection?.onToggleAll()}
    >
      <Checkbox.HiddenInput data-select-all="" />
      <Checkbox.Control />
    </Checkbox.Root>
  );
}

/** Stable for the same reason, and so one tick does not rebuild every row's checkbox. */
function SelectRowCell({ column, row }: CellContext<DatasetTableRowData, unknown>) {
  const { rowSelection } = column.columnDef.meta ?? {};
  return (
    <RowCheckbox
      rowIndex={row.index}
      checked={rowSelection?.selectedRows.has(row.index) ?? false}
      onToggle={(index) => rowSelection?.onToggleRow(index)}
    />
  );
}

/** The selection checkbox column, then one column per dataset column. */
function buildTableColumns({
  columnHelper,
  columns,
  allSelected,
  rowCount,
  selectedRows,
  clearRowSelection,
  selectAllRows,
  toggleRowSelection,
  withFilterControl = false,
}: {
  columnHelper: ReturnType<typeof createColumnHelper<DatasetTableRowData>>;
  columns: EditorColumn[];
  /** Draws the sort arrows and filter funnel after each column's name (the dataset page). */
  withFilterControl?: boolean;
  allSelected: boolean;
  rowCount: number;
  selectedRows: Set<number>;
  clearRowSelection: () => void;
  selectAllRows: (rowCount: number) => void;
  toggleRowSelection: (row: number) => void;
}): ColumnDef<DatasetTableRowData>[] {
  const cols: ColumnDef<DatasetTableRowData>[] = [];

  cols.push(
    columnHelper.display({
      id: "select",
      header: SelectAllHeader,
      cell: SelectRowCell,
      size: CHECKBOX_WIDTH_PX,
      enableResizing: false,
      meta: {
        columnType: "checkbox",
        columnId: "__checkbox__",
        rowSelection: {
          selectedRows,
          allSelected,
          onToggleRow: toggleRowSelection,
          onToggleAll: () => (allSelected ? clearRowSelection() : selectAllRows(rowCount)),
        },
      },
    }) as ColumnDef<DatasetTableRowData>,
  );

  for (const column of columns) {
    cols.push(
      columnHelper.accessor((row) => row.dataset[column.id], {
        id: `dataset.${column.id}`,
        header: DataColumnHeader,
        cell: (info) => info.getValue(),
        meta: {
          columnType: "dataset",
          columnId: column.id,
          columnName: column.name,
          dataType: column.type,
          hasFilterControl: withFilterControl,
        },
      }) as ColumnDef<DatasetTableRowData>,
    );
  }

  return cols;
}

/**
 * Narrowing the rows (search text or column filters) puts the reader on page 1; undoing all of it
 * puts them back where they were. The selection never survives a change.
 */
function useSearchChange({
  setSearchInput,
  setColumnFilters,
  searchInput,
  columnFilters,
  setPage,
  page,
  pageBeforeSearch,
  clearRowSelection,
}: {
  setSearchInput: (next: string) => void;
  setColumnFilters: (next: ColumnFilter[]) => void;
  searchInput: string;
  columnFilters: readonly ColumnFilter[];
  setPage: (page: number) => void;
  page: number;
  pageBeforeSearch: { current: number | undefined };
  clearRowSelection: () => void;
}) {
  const narrow = useCallback(
    ({ text, filters }: { text: string; filters: readonly ColumnFilter[] }) => {
      if (text.trim() || filters.length > 0) {
        pageBeforeSearch.current ??= page;
        setPage(1);
      } else {
        setPage(pageBeforeSearch.current ?? 1);
        pageBeforeSearch.current = undefined;
      }
      clearRowSelection();
    },
    [clearRowSelection, page, pageBeforeSearch, setPage],
  );
  // Event handlers rather than effects, so StrictMode cannot replay them.
  const onSearchChange = useCallback(
    (next: string) => {
      setSearchInput(next);
      narrow({ text: next, filters: columnFilters });
    },
    [columnFilters, narrow, setSearchInput],
  );
  const onFiltersChange = useCallback(
    (next: ColumnFilter[]) => {
      setColumnFilters(next);
      narrow({ text: searchInput, filters: next });
    },
    [narrow, searchInput, setColumnFilters],
  );
  return { onSearchChange, onFiltersChange };
}

/**
 * In-memory mode: every change to the working copy flows to the host through `onUpdateDataset`.
 * Subscribes to the store directly, since render-effect ordering would race the initial load.
 */
function useInMemoryPropagation({
  datasetId,
  store,
  loadedRef,
  lastPropagatedRef,
  onUpdateDataset,
  inMemoryDataset,
}: {
  datasetId: string | undefined;
  store: ReturnType<typeof createDatasetEditorStore>;
  loadedRef: { current: boolean };
  lastPropagatedRef: { current: EditorRecord[] | null };
  onUpdateDataset: ((dataset: InMemoryDataset & { datasetId?: string }) => void) | undefined;
  inMemoryDataset: InMemoryDataset | undefined;
}) {
  const onUpdateDatasetRef = useRef(onUpdateDataset);
  onUpdateDatasetRef.current = onUpdateDataset;
  const inMemoryMetaRef = useRef({
    datasetId: inMemoryDataset?.datasetId,
    name: inMemoryDataset?.name,
  });
  useEffect(() => {
    if (datasetId) return;
    return store.subscribe((state, prevState) => {
      if (!loadedRef.current) return;
      if (state.records === prevState.records) return;
      if (lastPropagatedRef.current === state.records) return;
      lastPropagatedRef.current = state.records;
      onUpdateDatasetRef.current?.({
        datasetId: inMemoryMetaRef.current.datasetId,
        name: inMemoryMetaRef.current.name,
        columnTypes: state.columns.map(({ name, type }) => ({ name, type })),
        datasetRecords: state.records.map((r) => ({ ...r })),
      });
    });
  }, [datasetId, lastPropagatedRef, loadedRef, store]);

  return inMemoryMetaRef;
}

/** The imperative controller external writers (AI generation streams) push rows through. */
function useEditorController({
  controllerRef,
  store,
}: {
  controllerRef: React.MutableRefObject<DatasetEditorController | null> | undefined;
  store: ReturnType<typeof createDatasetEditorStore>;
}) {
  useEffect(() => {
    if (!controllerRef) return;
    controllerRef.current = {
      addRow: (record) => store.getState().upsertExternalRecord(record),
      updateRow: (record) => store.getState().upsertExternalRecord(record),
      removeRow: (recordId) => store.getState().removeExternalRecord(recordId),
      getColumns: () => store.getState().columns,
    };
    return () => {
      controllerRef.current = null;
    };
  }, [controllerRef, store]);
}

/** Closes a disclosure the moment its content is withdrawn, so the two cannot disagree. */
function useCloseWhen({ shouldClose, close }: { shouldClose: boolean; close: () => void }) {
  useEffect(() => {
    if (shouldClose) close();
  }, [shouldClose, close]);
}

/** A click outside the table clears the selected cell. */
function useClearSelectionOnOutsideClick({
  store,
  tableRef,
  setSelectedCell,
}: {
  store: ReturnType<typeof createDatasetEditorStore>;
  tableRef: { readonly current: HTMLTableElement | null };
  setSelectedCell: (cell: undefined) => void;
}) {
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (!store.getState().selectedCell) return;
      if (tableRef.current?.contains(e.target as Node)) return;
      setSelectedCell(undefined);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [store, tableRef, setSelectedCell]);
}

/** Downloads the dataset as CSV: the whole saved dataset, or the in-memory copy as held. */
function useEditorCsvDownload({
  projectId,
  datasetId,
  datasetName,
  columns,
  store,
}: {
  projectId: string | undefined;
  datasetId: string | undefined;
  datasetName: string | null | undefined;
  columns: EditorColumn[];
  store: ReturnType<typeof createDatasetEditorStore>;
}) {
  const downloadDataset = datasetClient.datasetRecord.download.useMutation();
  const downloadCSV = useCallback(async () => {
    const exported = await exportedEditorData({
      datasetId,
      held: { columns, records: store.getState().records },
      fetchWhole: (id) =>
        downloadDataset.mutateAsync({ projectId: projectId ?? "", datasetId: id }),
    });
    if (exported) downloadEditorCsv({ ...exported, datasetName });
  }, [columns, datasetId, datasetName, downloadDataset, projectId, store]);

  return { downloadCSV, isDownloading: downloadDataset.isPending };
}

export function DatasetEditorTable({
  datasetId,
  inMemoryDataset,
  onUpdateDataset,
  title,
  hideButtons = false,
  isEmbedded = false,
  floatingSelectionBar = false,
  reviewTools = false,
  canEditDatasetRecord = true,
  bottomSpace,
  controllerRef,
  onColumnsChanged,
  editorPortalRef,
  headerActions,
  headerSlot,
  readEnabled = true,
}: {
  datasetId?: string;
  inMemoryDataset?: InMemoryDataset;
  onUpdateDataset?: (dataset: InMemoryDataset & { datasetId?: string }) => void;
  title?: ReactNode;
  hideButtons?: boolean;
  isEmbedded?: boolean;
  /** Gate the record read: when false the editor does not fetch records (the
   *  dataset is still preparing or failed, ADR-032 I-READY). Defaults to true
   *  so existing hosts are unaffected. */
  readEnabled?: boolean;
  /** Render the row-selection actions as a floating bottom-center bar instead
   *  of an inline toolbar button. For standalone pages (the dataset detail
   *  page); leave off inside modals/drawers where a viewport-fixed bar would
   *  sit behind the overlay. */
  floatingSelectionBar?: boolean;
  /** The dataset page's reading tools: column filters, hiding columns and the row panel. Off by
   *  default, so a host that lends the grid (the workflow studio) renders it as before. */
  reviewTools?: boolean;
  /** Page-specific actions rendered at the end of the chrome button row. */
  headerActions?: ReactNode;
  /** Page mode: the page header element that receives the heading, counts, save state and
   *  buttons; the search row stays above the grid. Omitted, the toolbar stays in the content. */
  headerSlot?: HTMLElement | null;
  /** Disable editing the dataset definition (columns) in the database. */
  canEditDatasetRecord?: boolean;
  bottomSpace?: string;
  controllerRef?: React.MutableRefObject<DatasetEditorController | null>;
  /** Called after column changes are saved (saved mode), so hosts can
   *  propagate the new shape (e.g. the workflow node merges new columns
   *  into its outputs). */
  onColumnsChanged?: (columnTypes: DatasetColumns) => void;
  /** Pass when hosting the editor inside a modal dialog so the floating
   *  cell editor stays within the dialog's pointer-events scope. */
  editorPortalRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const { project } = useOrganizationTeamProject();
  const [store] = useState(() => createDatasetEditorStore());
  const editColumnsDrawer = useDisclosure();
  const addRowsFromCSVModal = useDisclosure();

  // ── Data loading ──────────────────────────────────────────────────

  // Saved datasets are read one page at a time (classic page N of M) instead of
  // the whole dataset, which previously truncated past a byte cap and silently
  // hid the rest. In-memory mode (no datasetId) keeps its full local copy.
  const {
    activeSearch,
    columnFilters,
    setColumnFilters,
    hasColumnFilters,
    isSearching,
    currentPage,
    databaseDataset,
    databaseDatasetError,
    hasSearchTakenTheGrid,
    holdingPreviousData,
    isLastPage,
    page,
    pageBeforeSearch,
    pageSize,
    searchInput,
    serverRecordCount,
    setPage,
    setPageSize,
    setSearchInput,
    sort,
    setSort,
    unsearchedRecordCount,
  } = useEditorDatasetPage({ datasetId, readEnabled, project });
  const hasReviewTools = reviewToolsApply({ reviewTools, datasetId });

  const datasetName = datasetId ? databaseDataset.data?.name : inMemoryDataset?.name;
  const columnTypes: DatasetColumns = useMemo(
    () =>
      editorColumnTypes({
        databaseColumns: databaseDataset.data?.columnTypes,
        inMemoryColumns: inMemoryDataset?.columnTypes,
        isDatabase: !!datasetId,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- in-memory columns sync on load only
    [datasetId, databaseDataset.data],
  );

  // Load data into the store. For in-memory mode this happens once on mount
  // (the editor owns the working copy afterwards; parent updates flow the
  // other way via onUpdateDataset).
  const loadedRef = useRef(false);
  const lastPropagatedRef = useRef<EditorRecord[] | null>(null);
  useEffect(() => {
    const loaded = editorDataToLoad({
      datasetId,
      page: holdingPreviousData ? undefined : databaseDataset.data,
      inMemoryDataset: loadedRef.current ? undefined : inMemoryDataset,
    });
    if (!loaded) return;
    store.getState().setData(loaded);
    loadedRef.current = true;
    lastPropagatedRef.current = store.getState().records;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetId, databaseDataset.data, holdingPreviousData, store]);

  useEditorController({ controllerRef, store });

  // ── Store subscriptions ───────────────────────────────────────────

  const columns = useStore(store, (s) => s.columns);
  const records = useStore(store, (s) => s.records);
  const pendingSavedChanges = useStore(store, (s) => s.pendingSavedChanges);
  const editingCell = useStore(store, (s) => s.editingCell);
  const selectedCell = useStore(store, (s) => s.selectedCell);
  const selectedRows = useStore(store, (s) => s.selectedRows);
  const expandedCells = useStore(store, (s) => s.expandedCells);
  const rowHeightMode = useStore(store, (s) => s.rowHeightMode);
  const autosave = useStore(store, (s) => s.autosave);

  // Actions are stable on the vanilla store
  const {
    setCellValue,
    setEditingCell,
    setSelectedCell,
    toggleCellExpanded,
    toggleRowSelection,
    selectAllRows,
    clearRowSelection,
    deleteSelectedRows,
    addRow,
    clearPendingChange,
    setAutosave,
  } = store.getState();

  const { onSearchChange, onFiltersChange } = useSearchChange({
    setSearchInput,
    setColumnFilters,
    searchInput,
    columnFilters,
    setPage,
    page,
    pageBeforeSearch,
    clearRowSelection,
  });

  // ── In-memory propagation ─────────────────────────────────────────

  const inMemoryMetaRef = useInMemoryPropagation({
    datasetId,
    store,
    loadedRef,
    lastPropagatedRef,
    onUpdateDataset,
    inMemoryDataset,
  });

  // ── Autosave sync (saved mode) ────────────────────────────────────

  const resolveFullRecord = useCallback(
    (_dbDatasetId: string, recordId: string) => {
      const { records, detachedRecords, columns } = store.getState();
      const record =
        records.find((r) => r.id === recordId) ?? detachedRecords.find((r) => r.id === recordId);
      if (!record) return undefined;
      // The grid holds number cells as text, so turn them back into numbers. Other columns are
      // saved as they are: converting a json cell would turn an untouched "123" into 123.
      const numberColumns = columns.filter((column) => column.type === "number");
      const [typedRecord] = convertRowsToColumnTypes([record], numberColumns);
      return { ...typedRecord, id: record.id };
    },
    [store],
  );
  const resolveColumns = useCallback(
    () => store.getState().columns.map((column) => column.name),
    [store],
  );
  const onStatus = useCallback(
    (state: AutosaveState, error?: string) => setAutosave(state, error),
    [setAutosave],
  );
  useDatasetRecordSync({
    projectId: project?.id,
    pendingSavedChanges,
    resolveFullRecord,
    resolveColumns,
    clearPendingChange,
    onStatus,
    // After a deletion settles, refresh the server total so the pager reflects
    // the smaller dataset and the clamp effect can snap off a now-empty last
    // page. Saved mode only — in-memory deletes never touch this query.
    onRecordsDeleted: datasetId
      ? () => {
          void databaseDataset.refetch();
        }
      : undefined,
  });

  // A search withdraws the CSV import dialog, but only unmounts it — the
  // disclosure still believes it's open, so clearing the search would reopen
  // it, stale and empty, without being asked. Tell the disclosure it closed,
  // so "withdrawn" and "closed" cannot disagree.
  useCloseWhen({
    shouldClose: hasSearchTakenTheGrid && addRowsFromCSVModal.open,
    close: addRowsFromCSVModal.onClose,
  });

  // ── Table assembly ────────────────────────────────────────────────

  const rowCount = records.length;
  // Show add-row only on last page (or in-memory), never during search (empty row wouldn't match).
  const showAddRow = (!datasetId || isLastPage) && !hasSearchTakenTheGrid;
  // A refused search leaves the rows read BEFORE it on screen: the store is only
  // written from a settled `data` (see the effect above), so an error leaves the
  // previous page in place. Those rows were never matched against the search,
  // and leaving them under a search box reads as "here is what matched" — a
  // complete, confident, false answer. Withdraw them and say what happened.
  const hasSearchFailed = isNarrowedReadRefused({ isSearching, sort, error: databaseDatasetError });
  // Match count only reportable once search settles; avoid false counts during in-flight or error.
  const isMatchCountKnown = !hasSearchFailed && !holdingPreviousData;
  const displayRowCount = displayedRowCount({ hasSearchFailed, showAddRow, rowCount });

  // Block page navigation while a record save is queued or in flight: switching
  // pages reloads the store (setData drops the prior page's records), so an
  // unsaved edit on the outgoing page would be stranded (resolveFullRecord can
  // no longer find it). The autosave debounce is short, so this is a brief gate.
  const hasPendingWrites =
    autosave.state === "saving" ||
    (datasetId ? Object.keys(pendingSavedChanges[datasetId] ?? {}).length > 0 : false);

  // The count chip shows the PG-authoritative whole-dataset total (`count`),
  // not just the rows on this page; the pager shows the position within it.
  // (Pagination replaced the old byte-cap truncation, so there is no longer a
  // partial-read state to surface.) `serverRecordCount` is derived once above.
  const totalRecordCount = serverRecordCount ?? rowCount;

  const rowData = useMemo((): DatasetTableRowData[] => {
    return Array.from({ length: displayRowCount }, (_, index) => {
      const record = records[index];
      const dataset = Object.fromEntries(columns.map((col) => [col.id, record?.[col.name] ?? ""]));
      const isEmpty = Object.values(dataset).every((v) => v === "");
      return { rowIndex: index, dataset, isEmpty };
    });
  }, [records, columns, displayRowCount]);

  const columnHelper = useMemo(() => createColumnHelper<DatasetTableRowData>(), []);

  const allSelected = selectedRows.size === rowCount && rowCount > 0;

  const visibility = useColumnVisibility({
    enabled: hasReviewTools,
    projectId: project?.id,
    datasetId,
    columns,
    data: databaseDataset.data,
    holdingPreviousData,
    hasFailed: !!databaseDatasetError,
    clearSelection: () => setSelectedCell(undefined),
  });
  const filterReview = useColumnFilterReview({
    enabled: hasReviewTools,
    datasetId,
    columnFilters,
    onFiltersChange,
    holdingPreviousData,
    hasFailed: !!databaseDatasetError,
    data: databaseDataset.data,
    hasPendingWrites,
    hiddenColumns: visibility.hidden,
    setSelectedCell,
    sort,
    onSortChange: (next) => {
      // A new order puts the reader back on page 1; the selection was made on the old order.
      setSort(next);
      setPage(1);
      clearRowSelection();
    },
  });

  const getRecords = useCallback(() => store.getState().records, [store]);
  const shownRead = useShownRead({
    read: {
      page: currentPage,
      pageSize,
      total: totalRecordCount,
      isNarrowed: isSearching,
    },
    holdingPreviousData,
    hasFailed: !!databaseDatasetError,
  });
  const rowPanel = useRowPanel({
    enabled: hasReviewTools,
    // A refused filter withdraws the rows, so the panel must not keep showing one of them.
    records: hasSearchFailed ? [] : records,
    getRecords,
    isSettled: isReadSettled({ holdingPreviousData, isLoading: databaseDataset.isLoading }),
    hasFailed: !!databaseDatasetError,
    currentPage,
    shownPage: shownRead.page,
    pageCount: Math.max(1, Math.ceil(totalRecordCount / pageSize)),
    pageSize: shownRead.pageSize,
    hasPendingWrites,
    setPage,
    clearRowSelection,
    setSelectedCell,
  });

  const hasFilterControl = !!filterReview.headerControls;
  const tableColumns = useMemo(
    () =>
      buildTableColumns({
        columnHelper,
        columns: visibility.visibleColumns,
        allSelected,
        rowCount,
        selectedRows,
        clearRowSelection,
        selectAllRows,
        toggleRowSelection,
        withFilterControl: hasFilterControl,
      }),
    [
      columnHelper,
      visibility.visibleColumns,
      allSelected,
      rowCount,
      selectedRows,
      clearRowSelection,
      selectAllRows,
      toggleRowSelection,
      hasFilterControl,
    ],
  );
  const onOpenRowFromButton = rowPanel.onOpenRowFromButton;
  const renderRowAction = useMemo(
    () => openRowActionRenderer({ onOpen: onOpenRowFromButton, rowCount }),
    [onOpenRowFromButton, rowCount],
  );

  const table = useReactTable({
    data: rowData,
    columns: tableColumns,
    getCoreRowModel: getCoreRowModel(),
  });

  // Scroll container detection for virtualization
  const tableRef = useRef<HTMLTableElement>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const container = scrollContainerOf(tableRef.current);
    if (container) setScrollContainer(container);
  }, []);

  useClearSelectionOnOutsideClick({ store, tableRef, setSelectedCell });

  const contextValue: DatasetTableContextValue = useMemo(
    () => ({
      rowHeightMode,
      expandedCells,
      editingCell,
      selectedCell,
      setCellValue,
      setEditingCell,
      setSelectedCell: rowPanel.selectCell,
      toggleCellExpanded,
      toggleRowSelection,
      renderImage,
      renderAttachment,
      renderRowAction,
      editorPortalRef,
    }),
    [
      renderRowAction,
      rowHeightMode,
      expandedCells,
      editingCell,
      selectedCell,
      setCellValue,
      setEditingCell,
      rowPanel.selectCell,
      toggleCellExpanded,
      toggleRowSelection,
      editorPortalRef,
    ],
  );

  useTableKeyboardNavigation({
    datasetColumns: visibility.visibleColumns,
    targets: [],
    displayRowCount,
    editingCell,
    selectedCell,
    setSelectedCell: rowPanel.selectCell,
    setEditingCell,
    toggleRowSelection,
    onOpenRow: rowPanel.onOpenRow,
  });

  const shouldVirtualize = rowCount > MAX_ROWS_WITHOUT_VIRTUALIZATION;

  // ── Actions chrome ────────────────────────────────────────────────

  const { downloadCSV, isDownloading } = useEditorCsvDownload({
    projectId: project?.id,
    datasetId,
    datasetName,
    columns,
    store,
  });

  const layout = editorLayout(isEmbedded);

  // "Add row" only appends an empty row at the bottom. It must not steal focus
  // into the first cell or pop the cell editor open: on an empty dataset the
  // new row is row 0, so auto-editing looks like the grid jumped into editing
  // the first cell on its own. The user clicks the new row to edit it.
  const handleAddRow = useCallback(() => {
    addRow();
  }, [addRow]);

  return (
    <VStack
      align="stretch"
      gap={3}
      width="full"
      height={layout.height}
      // Room for the open row panel: toolbar, selection bar, grid and pager all stay clear of it.
      paddingInlineEnd={{ base: 0, md: `${rowPanel.reservedWidth}px` }}
      data-testid="dataset-editor-table"
    >
      <EditorToolbar
        datasetName={datasetName}
        title={title}
        isSearching={isSearching}
        isMatchCountKnown={isMatchCountKnown}
        totalRecordCount={totalRecordCount}
        unsearchedRecordCount={unsearchedRecordCount.current}
        datasetId={datasetId}
        autosave={autosave}
        searchInput={searchInput}
        hasPendingWrites={hasPendingWrites}
        onSearchChange={onSearchChange}
        hideButtons={hideButtons}
        isDownloading={isDownloading}
        onDownload={() => void downloadCSV()}
        hasSearchTakenTheGrid={hasSearchTakenTheGrid}
        onAddRows={() => addRowsFromCSVModal.onOpen()}
        canEditDatasetRecord={canEditDatasetRecord}
        onEditColumns={() => {
          rowPanel.close();
          editColumnsDrawer.onOpen();
        }}
        headerActions={headerActions}
        headerSlot={headerSlot}
        reviewBar={reviewBarOf({
          filterBar: filterReview.reviewBar,
          picker: visibility.picker,
          hiddenCount: visibility.hiddenCount,
          onShowAll: visibility.showAll,
        })}
      />

      <EditorSelectionBar
        scopeLabel={selectionScopeLabel({ hasReviewTools, totalRecordCount, pageSize })}
        selectedRowCount={selectedRows.size}
        floating={floatingSelectionBar && rowPanel.reservedWidth === 0}
        onClear={clearRowSelection}
        onDelete={() => deleteSelectedRows()}
      />

      <Box
        width="full"
        overflowX="auto"
        overflowY="auto"
        flex={layout.gridFlex}
        maxHeight={layout.gridMaxHeight}
        borderWidth="1px"
        borderColor="border.emphasized"
        borderRadius="md"
        css={{
          ...datasetTableCss,
          "& table": {
            width: "100%",
            borderCollapse: "separate",
            borderSpacing: 0,
            tableLayout: "fixed",
          },
          "& thead th": { position: "sticky", top: 0, zIndex: 2 },
        }}
      >
        <DatasetTableProvider value={contextValue}>
          <ColumnFilterProvider value={filterReview.headerControls}>
            <table
              ref={tableRef}
              id={GRID_ID}
              data-testid="dataset-editor-grid"
              style={{
                minWidth:
                  rowPanel.firstColumnWidth +
                  visibility.visibleColumns.length * MIN_COLUMN_WIDTH_PX,
              }}
            >
              <colgroup>
                <col style={{ width: rowPanel.firstColumnWidth }} />
                {visibility.visibleColumns.map((col) => (
                  <col key={col.id} />
                ))}
              </colgroup>
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <HeaderCell key={header.id} header={header} />
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody>
                <VirtualizedTableBody
                  rows={table.getRowModel().rows}
                  scrollContainer={scrollContainer}
                  columnCount={table.getAllColumns().length}
                  columnsKey={visibility.visibleColumns.map((column) => column.id).join("|")}
                  selectedRows={selectedRows}
                  activeDatasetId={datasetId ?? "in-memory"}
                  isLoading={!!datasetId && databaseDataset.isLoading}
                  shouldVirtualize={shouldVirtualize}
                  disableVirtualization={false}
                  displayRowCount={displayRowCount}
                  openRowIndex={rowPanel.openRowIndex}
                />
              </tbody>
            </table>
          </ColumnFilterProvider>

          {/* A search with no matches leaves the grid empty (the phantom add-row
              is withdrawn, so `displayRowCount` is 0) — unreadable alone, since
              it looks like a dataset with no rows. Sits INSIDE the grid's
              border, held until the read settles so the message doesn't flash
              between keystrokes. */}
          <SearchNotices
            activeSearch={activeSearch}
            hasColumnFilters={hasColumnFilters}
            onClearFilters={() => onFiltersChange([])}
            hasSort={sort !== undefined}
            onClearSort={() => {
              setSort(undefined);
              setPage(1);
            }}
            clearDisabled={hasPendingWrites}
            hasSearchFailed={hasSearchFailed}
            isSettled={!databaseDataset.isLoading && !holdingPreviousData}
            rowCount={rowCount}
          />
        </DatasetTableProvider>
      </Box>

      <HStack>
        {showAddRow && (
          <Button size="sm" variant="ghost" data-testid="add-row" onClick={handleAddRow}>
            <Plus size={14} /> Add row
          </Button>
        )}
        <Spacer />
      </HStack>
      {datasetId && (
        <Box
          // The panel narrows the bar: stack the count above the pages so they never overlap.
          css={pagerStackCss({ reservedWidth: rowPanel.reservedWidth })}
        >
          <EditorPager
            page={currentPage}
            pageSize={pageSize}
            totalCount={totalRecordCount}
            isLoading={databaseDataset.isLoading}
            navDisabled={hasPendingWrites}
            clearRowSelection={clearRowSelection}
            setPage={setPage}
            setPageSize={setPageSize}
          />
        </Box>
      )}
      {bottomSpace && <Box height={bottomSpace} flexShrink={0} />}

      <RowPanelView
        rowPanel={rowPanel}
        total={rowPanelTotal({
          totalRecordCount: shownRead.total,
          currentPage: shownRead.page,
          pageSize: shownRead.pageSize,
          rowCount,
        })}
        isNarrowed={shownRead.isNarrowed}
        columns={columns}
        isEditing={!!editingCell}
      />

      <EditorOverlays
        isEditColumnsOpen={editColumnsDrawer.open}
        onCloseEditColumns={editColumnsDrawer.onClose}
        datasetId={datasetId}
        datasetName={datasetName}
        columnTypes={columnTypes}
        onColumnsSaved={(updated) =>
          applySavedColumns({
            updated,
            datasetId,
            refetch: () => void databaseDataset.refetch(),
            onColumnsChanged,
            store,
            inMemoryMetaRef,
            inMemoryDatasetId: inMemoryDataset?.datasetId,
          })
        }
        isCsvModalOpen={addRowsFromCSVModal.open}
        hasSearchTakenTheGrid={hasSearchTakenTheGrid}
        onCloseCsvModal={() => {
          addRowsFromCSVModal.onClose();
          void databaseDataset.refetch();
        }}
      />
    </VStack>
  );
}

/** The reading tools belong to a saved dataset; an in-memory copy has no server to narrow. */
function reviewToolsApply({
  reviewTools,
  datasetId,
}: {
  reviewTools: boolean;
  datasetId: string | undefined;
}): boolean {
  return reviewTools && !!datasetId;
}

/** Stacks the pager's count above its pages while the row panel narrows the editor. */
function pagerStackCss({ reservedWidth }: { reservedWidth: number }) {
  if (reservedWidth <= 0) return undefined;
  return {
    "@media (min-width: 48em)": {
      "& [data-testid=pagination]": { gridTemplateColumns: "minmax(0, 1fr)" },
    },
  };
}

/** Page N of M; a page or size change clears the row selection. */
function EditorPager({
  clearRowSelection,
  setPage,
  setPageSize,
  page,
  pageSize,
  totalCount,
  isLoading,
  navDisabled,
}: {
  page: number;
  pageSize: number;
  totalCount: number;
  isLoading: boolean;
  /** Blocked while a record save is queued or in flight: a page switch would strand the edit. */
  navDisabled: boolean;
  clearRowSelection: () => void;
  setPage: (page: number) => void;
  setPageSize: (pageSize: number) => void;
}) {
  return (
    <Pagination
      page={page}
      pageSize={pageSize}
      totalCount={totalCount}
      isLoading={isLoading}
      navDisabled={navDisabled}
      onPageChange={(nextPage) => {
        clearRowSelection();
        setPage(nextPage);
      }}
      onPageSizeChange={(nextSize) => {
        clearRowSelection();
        setPageSize(nextSize);
        setPage(1);
      }}
    />
  );
}

function HeaderCell({ header }: { header: Header<DatasetTableRowData, unknown> }) {
  return (
    <th title={header.column.columnDef.meta?.columnName}>
      {header.isPlaceholder
        ? null
        : flexRender(header.column.columnDef.header, header.getContext())}
    </th>
  );
}

/** Floating in a host that owns the page, inline above the grid when the editor is embedded. */
function EditorSelectionBar({
  selectedRowCount,
  scopeLabel,
  floating,
  onClear,
  onDelete,
}: {
  selectedRowCount: number;
  /** Names what the count covers when the dataset spans pages. */
  scopeLabel?: (count: number) => string;
  floating: boolean;
  onClear: () => void;
  onDelete: () => void;
}) {
  if (selectedRowCount === 0) return null;
  return (
    <SelectionActionBar
      label={scopeLabel ? scopeLabel(selectedRowCount) : `${selectedRowCount} selected`}
      onClear={onClear}
      placement={floating ? "floating" : "inline"}
      forTable={GRID_ID}
      testId="dataset-selection-bar"
    >
      <Button
        size="xs"
        variant="outline"
        colorPalette="red"
        data-testid="delete-selected-rows"
        onClick={onDelete}
      >
        <Trash2 size={14} /> Delete
      </Button>
    </SelectionActionBar>
  );
}

/** The edit-columns drawer and the CSV import dialog. */
function EditorOverlays({
  isEditColumnsOpen,
  onCloseEditColumns,
  datasetId,
  datasetName,
  columnTypes,
  onColumnsSaved,
  isCsvModalOpen,
  hasSearchTakenTheGrid,
  onCloseCsvModal,
}: {
  isEditColumnsOpen: boolean;
  onCloseEditColumns: () => void;
  datasetId: string | undefined;
  datasetName: string | null | undefined;
  columnTypes: DatasetColumns;
  onColumnsSaved: (updated: { name: string; columnTypes: DatasetColumns }) => void;
  isCsvModalOpen: boolean;
  hasSearchTakenTheGrid: boolean;
  onCloseCsvModal: () => void;
}) {
  return (
    <>
      {isEditColumnsOpen && (
        <AddOrEditDatasetDrawer
          open={isEditColumnsOpen}
          onClose={onCloseEditColumns}
          datasetToSave={{
            datasetId,
            name: datasetName ?? undefined,
            columnTypes,
          }}
          localOnly={!datasetId}
          onSuccess={(updated) => {
            onCloseEditColumns();
            onColumnsSaved(updated);
          }}
        />
      )}

      {/* Withdrawn once a search owns the grid, for the same reason its toolbar
        button is: rows imported here land at the end of the dataset, outside
        the matches on screen. The effect above is what makes the withdrawal
        stick — unmounting alone would leave the disclosure believing it is
        still open, and clearing the search would bring it back. */}
      {datasetId && isCsvModalOpen && !hasSearchTakenTheGrid && (
        <AddRowsFromCSVModal
          isOpen={isCsvModalOpen}
          onClose={() => {
            onCloseCsvModal();
          }}
          datasetId={datasetId}
          columnTypes={columnTypes}
        />
      )}
    </>
  );
}

/** A read the grid can trust: loaded, and not the previous page held while the next loads. */
function isReadSettled({
  holdingPreviousData,
  isLoading,
}: {
  holdingPreviousData: boolean;
  isLoading: boolean;
}): boolean {
  return !holdingPreviousData && !isLoading;
}

/** The filter bar plus the Columns menu and its hidden-count note. */
function reviewBarOf({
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

/** The open row's panel, or nothing while no row is open. */
function RowPanelView({
  rowPanel,
  total,
  isNarrowed,
  columns,
  isEditing,
}: {
  rowPanel: ReturnType<typeof useRowPanel>;
  total: number;
  isNarrowed: boolean;
  columns: EditorColumn[];
  isEditing: boolean;
}) {
  if (!rowPanel.record || rowPanel.position === undefined) return null;
  return (
    <DatasetRowPanel
      title={rowPanelTitle({ position: rowPanel.position, total, isNarrowed })}
      record={rowPanel.record}
      columns={columns}
      canPrevious={rowPanel.canPrevious}
      canNext={rowPanel.canNext}
      onPrevious={rowPanel.previous}
      onNext={rowPanel.next}
      onClose={rowPanel.close}
      canClose={() => !isEditing}
    />
  );
}

/** Each saved row's open control, drawn over its last cell; the trailing add-row gets none. */
function openRowActionRenderer({
  onOpen,
  rowCount,
}: {
  onOpen: ((row: number) => void) | undefined;
  rowCount: number;
}): ((rowIndex: number) => ReactNode) | undefined {
  if (!onOpen) return undefined;
  return (rowIndex) =>
    rowIndex < rowCount ? <OpenRowButton rowIndex={rowIndex} onOpen={onOpen} /> : null;
}

function OpenRowButton({ rowIndex, onOpen }: { rowIndex: number; onOpen: (row: number) => void }) {
  return (
    <Tooltip content="Open row (Shift+Enter)">
      <IconButton
        size="2xs"
        variant="ghost"
        color="fg.subtle"
        aria-label={`Open row ${rowIndex + 1}`}
        onClick={(event) => {
          event.stopPropagation();
          onOpen(rowIndex);
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <Maximize2 size={12} />
      </IconButton>
    </Tooltip>
  );
}

function RowCheckbox({
  rowIndex,
  checked,
  onToggle,
}: {
  rowIndex: number;
  checked: boolean;
  onToggle: (row: number) => void;
}) {
  return (
    <Checkbox.Root
      size="sm"
      aria-label={`Select row ${rowIndex + 1}`}
      checked={checked}
      onCheckedChange={() => onToggle(rowIndex)}
      onClick={(e) => e.stopPropagation()}
    >
      <Checkbox.HiddenInput />
      <Checkbox.Control />
    </Checkbox.Root>
  );
}

/** The editor's chrome row: heading, counts, save state, row search and dataset management. */
function EditorToolbar({
  datasetName,
  title,
  isSearching,
  isMatchCountKnown,
  totalRecordCount,
  unsearchedRecordCount,
  datasetId,
  autosave,
  searchInput,
  hasPendingWrites,
  onSearchChange,
  hideButtons,
  isDownloading,
  onDownload,
  hasSearchTakenTheGrid,
  onAddRows,
  canEditDatasetRecord,
  onEditColumns,
  headerActions,
  headerSlot,
  reviewBar,
}: {
  datasetName: ComponentProps<typeof EditorTableHeading>["datasetName"];
  /** The dataset page's quiet toolbar (search, filter chips); omitted, the plain search box. */
  reviewBar?: Pick<TableToolbarProps, "filters" | "onClearFilters" | "columns" | "actions">;
  title: ReactNode;
  isSearching: boolean;
  isMatchCountKnown: boolean;
  totalRecordCount: Parameters<typeof rowCountLabel>[0]["totalRecordCount"];
  unsearchedRecordCount: number | undefined;
  datasetId: string | undefined;
  autosave: { state: AutosaveState; error?: string };
  searchInput: string;
  hasPendingWrites: boolean;
  onSearchChange: (next: string) => void;
  hideButtons: boolean;
  isDownloading: boolean;
  onDownload: () => void;
  hasSearchTakenTheGrid: boolean;
  onAddRows: () => void;
  canEditDatasetRecord: boolean;
  onEditColumns: () => void;
  headerActions: ReactNode;
  headerSlot?: HTMLElement | null;
}) {
  const heading = <EditorTableHeading datasetName={datasetName} title={title} />;
  const counts = (
    <>
      <Text textStyle="bodySm" flexShrink={0} color="fg.muted" data-testid="dataset-row-count">
        {/* With no match count to report (see `isMatchCountKnown`), the count
          on hand describes unsearched rows, so reporting it as the result
          of the search would be false. Report the dataset's own size
          instead, and say nothing at all when even that is not known. */}
        {rowCountLabel({
          isSearching,
          isMatchCountKnown,
          totalRecordCount,
          unsearchedRecordCount,
        })}
      </Text>
      {datasetId && <SaveStatusChip state={autosave.state} error={autosave.error} />}
    </>
  );
  const toolbar = reviewBar ? (
    <TableToolbar
      search={{
        value: searchInput,
        onChange: onSearchChange,
        placeholder: "Search rows",
        ariaLabel: "Search rows",
        testId: "dataset-row-search",
      }}
      // Gated on pending writes for the same reason page navigation is: a new search reloads
      // the store and would drop an edit still on its way to being saved.
      disabled={hasPendingWrites}
      {...reviewBar}
    />
  ) : null;
  const searchBox = reviewBar ? null : (
    <>
      {/* Saved datasets only — see the `activeSearch` note above. Placed
        outside the `!hideButtons` group on purpose: that group is the
        dataset-management toolbar, and search is a way of reading the grid,
        not of managing the dataset. */}
      {datasetId && (
        <Box maxWidth="240px">
          <SearchInput
            size="sm"
            // `SearchInput` carries `role="searchbox"`, which keeps this
            // distinct from the grid's cell editors (`textbox`) for both
            // assistive tech and role-based queries.
            aria-label="Search rows"
            placeholder="Search rows"
            data-testid="dataset-row-search"
            value={searchInput}
            // Gated on pending writes for the same reason page navigation is:
            // a new search reloads the store, and an edit still on its way to
            // being saved refers to a row that reload drops — it would be
            // discarded with nothing shown. The autosave debounce is short.
            disabled={hasPendingWrites}
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </Box>
      )}
    </>
  );
  const actions = (
    <>
      {!hideButtons && (
        <>
          <Button
            size="sm"
            variant="ghost"
            data-testid="download-csv"
            loading={isDownloading}
            onClick={onDownload}
          >
            <Download size={16} /> Download as CSV
          </Button>
          {datasetId && !hasSearchTakenTheGrid && (
            <Button size="sm" variant="ghost" data-testid="add-rows-from-csv" onClick={onAddRows}>
              <Upload size={16} /> Add rows
            </Button>
          )}
          {canEditDatasetRecord && (
            <Button size="sm" variant="outline" data-testid="edit-columns" onClick={onEditColumns}>
              <Edit2 size={14} /> Edit columns
            </Button>
          )}
        </>
      )}
      {headerActions}
    </>
  );

  if (headerSlot) {
    return (
      <>
        {createPortal(
          <>
            {heading}
            {counts}
            <Spacer />
            {actions}
          </>,
          headerSlot,
        )}
        {toolbar ?? (
          <HStack gap={3} align="center" width="full">
            {searchBox}
          </HStack>
        )}
      </>
    );
  }

  return (
    <>
      <HStack gap={3} align="center" width="full">
        {heading}
        {counts}
        <Spacer />
        {searchBox}
        {actions}
      </HStack>
      {toolbar}
    </>
  );
}

/**
 * Compact autosave indicator: nothing when idle, spinner while saving, check
 * on success, and a loud error with the message when a save fails: a
 * blocked save must never look like a successful one.
 */
export function SaveStatusChip({ state, error }: { state: AutosaveState; error?: string }) {
  if (state === "saving") {
    return (
      <HStack gap={1} color="fg.muted" data-testid="save-status-saving">
        <Spinner size="xs" />
        <Text textStyle="caption">Saving…</Text>
      </HStack>
    );
  }
  if (state === "saved") {
    return (
      <HStack gap={1} color="green.fg" data-testid="save-status-saved">
        <Check size={13} />
        <Text textStyle="caption">Saved</Text>
      </HStack>
    );
  }
  if (state === "error") {
    return (
      <Tooltip content={error ?? "Unknown error"}>
        <HStack gap={1} color="red.fg" data-testid="save-status-error">
          <X size={13} />
          <Text textStyle="caption">Failed to save</Text>
        </HStack>
      </Tooltip>
    );
  }
  return null;
}
