/**
 * User-facing copy for the dataset editor, kept as pure builders so the strings
 * are pinned by tests and can't silently drift (copywriting.md: copy hidden
 * behind a `(?)` tooltip is pinned to the code by a test).
 */
import { DATASET_COLUMN_FILTERS_MAX } from "@langwatch/dataset-contract";

/**
 * Fixed `en-US` separator (1,640), not `toLocaleString()` (runtime
 * locale), so the copy is deterministic across browsers/CI and the
 * pinned-copy test doesn't break under a non-en locale (`1.640` / `1 640`).
 */
const recordCountFormatter = new Intl.NumberFormat("en-US");

/** Format a record count with the editor's fixed thousands separator. */
export const formatRecordCount = (count: number): string => recordCountFormatter.format(count);

/** Show both match count and total so neither alone misleads. Omit total when
 * unsearched read hasn't settled.
 */
export const formatSearchRecordCount = ({
  matched,
  total,
}: {
  matched: number;
  total?: number;
}): string =>
  total === undefined
    ? `${formatRecordCount(matched)} matching ${matched === 1 ? "record" : "records"}`
    : `${formatRecordCount(matched)} of ${formatRecordCount(total)} records`;

/** The count chip with no search in effect: "679 records", "1 record". */
export const plainRecordCount = (count: number): string =>
  `${formatRecordCount(count)} ${count === 1 ? "record" : "records"}`;

/**
 * Shown in the grid when the server refused or failed the search. The toast
 * carries the reason and dismisses; this stays, so the screen never settles
 * into looking like a search that returned something.
 */
export const searchFailedMessage = (search: string): string =>
  `Couldn’t run the search for “${search}”.`;

/**
 * Shown in place of the grid when a search matched nothing, repeating the
 * searched text — with a debounce between typing and results, the user
 * needs to see which search this belongs to.
 */
export const noSearchMatchesMessage = (search: string): string => `No records match “${search}”.`;

/** Shown in place of the grid when column filters (with or without search text) match nothing. */
export const NO_FILTER_MATCHES_MESSAGE = "No records match these filters.";

/** Shown when the filtered read was refused or failed; never a partial answer. */
export const FILTER_FAILED_MESSAGE = "Couldn’t filter this dataset.";

export const CLEAR_FILTERS_LABEL = "Clear filters";

export const SORT_FAILED_MESSAGE = "Couldn’t sort this dataset.";

export const CLEAR_SORT_LABEL = "Clear sort";

/** The heading over values offered from the rows read so far. */
export const SEEN_VALUES_HEADING = "From rows loaded so far";

/** What a blank value is called in the pick list. */
export const EMPTY_VALUE_LABEL = "Empty";

/** "3 selected on this page": a selection never reaches rows on other pages. */
export const selectedOnThisPageLabel = (count: number): string => `${count} selected on this page`;

/** "3 hidden" beside the Columns menu. */
export const hiddenColumnsLabel = (count: number): string => `${count} hidden`;

/** The row panel's title: a position in the dataset, or among the matches while narrowed. */
export const rowPanelTitle = ({
  position,
  total,
  isNarrowed,
}: {
  position: number;
  total: number;
  isNarrowed: boolean;
}): string =>
  `${isNarrowed ? "Match" : "Row"} ${formatRecordCount(position)} of ${formatRecordCount(total)}`;

/** Shown in a column's filter form once the read cannot take another filter. */
export const FILTER_LIMIT_MESSAGE = `At most ${DATASET_COLUMN_FILTERS_MAX} filters can be on at once. Remove one to filter this column.`;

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
