/**
 * The pieces of the review toolbar that are not the filter form: the notices for a search that
 * returned nothing, the bar that joins filters with the Columns menu, and the selection scope.
 */
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import type { TableToolbarProps } from "@langwatch/design-system/table-toolbar";

import {
  CLEAR_FILTERS_LABEL,
  FILTER_FAILED_MESSAGE,
  NO_FILTER_MATCHES_MESSAGE,
  noSearchMatchesMessage,
  searchFailedMessage,
  selectedOnThisPageLabel,
} from "../../../../model/dataset-editor-copy.ts";
import { HiddenColumnsNote } from "./hidden-columns-note.tsx";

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
