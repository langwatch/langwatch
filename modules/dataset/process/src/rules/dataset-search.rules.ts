import {
  datasetCellText,
  DatasetTooLargeToSearchError,
  stripJsonWhitespace,
  type DatasetColumnFilter,
} from "@langwatch/dataset-contract";

/** Row search by cell content value (not columns). Predicate shared to keep
 * same rows across storage layouts (s3_jsonl vs postgres).
 */

/**
 * What one search may read, as the project's organization answers for a read
 * holding a whole dataset in memory. A recorded size can be missing or stale,
 * so the byte limit is measured during the scan too.
 */
export type DatasetSearchCaps = { maxRows: number; maxBytes: number };

/**
 * How many postgres-backed rows are read per scan round. s3_jsonl is
 * naturally batched by chunk; postgres has no such unit, so it slices to
 * keep the same property — heap holds one batch plus the page's matches.
 */
export const DATASET_SEARCH_SCAN_BATCH = 1_000;

/**
 * Reduce a raw search input to the text to match on, or `undefined` when there
 * is nothing to search for. Whitespace-only input is "no search" rather than a
 * search for a space, which would match almost every row.
 */
export const normalizeDatasetSearch = (search: string | undefined | null): string | undefined => {
  const trimmed = search?.trim();
  return trimmed ? trimmed : undefined;
};

/** What one row search asks: text over every cell, and/or conditions on named columns. */
export type DatasetRowSearch = {
  text?: string;
  columnFilters?: readonly DatasetColumnFilter[];
};

/**
 * Reduce the raw text and column filters to a search. Blank `contains` values are dropped;
 * `is ""` is kept to find empty cells. Nothing left means an inactive search.
 */
export const buildDatasetRowSearch = ({
  search,
  columnFilters,
}: {
  search?: string | null;
  columnFilters?: readonly DatasetColumnFilter[] | null;
}): DatasetRowSearch => {
  const text = normalizeDatasetSearch(search);
  const filters: DatasetColumnFilter[] = [];
  for (const filter of columnFilters ?? []) {
    if (filter.operator === "is") {
      filters.push(filter);
      continue;
    }
    const value = filter.value.trim();
    if (value) filters.push({ ...filter, value });
  }
  return { text, columnFilters: filters.length > 0 ? filters : undefined };
};

/** Whether a search asks for anything: text, or at least one column filter. */
export const isDatasetRowSearchActive = (search: DatasetRowSearch): boolean =>
  !!search.text || (search.columnFilters?.length ?? 0) > 0;

const matchesColumnFilter = (
  entry: Record<string, unknown>,
  filter: DatasetColumnFilter,
): boolean => {
  const cell = Object.hasOwn(entry, filter.column) ? entry[filter.column] : undefined;
  const text = datasetCellText(cell);
  if (filter.operator === "is") return text === filter.value;
  const needle = filter.value.toLowerCase();
  if (text.toLowerCase().includes(needle)) return true;
  // The grid and the panel show JSON indented, so text copied from there must match too.
  return indentedText(cell).toLowerCase().includes(needle);
};

/**
 * The JSON of a cell indented as the grid shows it, or "" when it is not JSON or when indenting
 * would change a number (a digit beyond 2^53 is rounded by parsing), which the grid does not do.
 */
const indentedText = (cell: unknown): string => {
  try {
    if (typeof cell === "string") {
      const trimmed = cell.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return "";
      const indented = JSON.stringify(JSON.parse(trimmed), null, 2) ?? "";
      return stripJsonWhitespace(indented) === stripJsonWhitespace(trimmed) ? indented : "";
    }
    if (typeof cell === "object" && cell !== null) return JSON.stringify(cell, null, 2) ?? "";
    return "";
  } catch {
    return "";
  }
};

/** Search matches cell values only (not columns), case-insensitive. Non-string
 * values stringified; null/undefined never match. Column filters must all hold too.
 */
export const matchesDatasetSearch = ({
  entry,
  search,
}: {
  entry: Record<string, unknown>;
  search: DatasetRowSearch;
}): boolean => {
  // `entry` is whatever was stored: `adaptS3JsonlRecord` assigns it straight
  // from a JSONL line with no shape check, so a line of `null` or a bare scalar
  // reaches here. Ordinary paging tolerates such a row and renders it blank —
  // a search must not be the one path that throws on it, because throwing here
  // fails the WHOLE search rather than skipping the one unreadable row.
  if (entry === null || typeof entry !== "object") return false;

  for (const filter of search.columnFilters ?? []) {
    if (!matchesColumnFilter(entry, filter)) return false;
  }
  if (!search.text) return true;
  const needle = search.text.toLowerCase();

  return Object.values(entry).some((value) => {
    return datasetCellText(value).toLowerCase().includes(needle);
  });
};

/** Refuses a search scan once it has read more rows or bytes than one search may. */
export function refuseSearchScan(
  rowsRead: number,
  bytesRead: number,
  caps: DatasetSearchCaps,
): void {
  if (rowsRead > caps.maxRows) {
    throw new DatasetTooLargeToSearchError({
      rowCount: rowsRead,
      maxRows: caps.maxRows,
    });
  }
  if (bytesRead > caps.maxBytes) {
    throw new DatasetTooLargeToSearchError({
      sizeBytes: bytesRead,
      maxBytes: caps.maxBytes,
    });
  }
}
