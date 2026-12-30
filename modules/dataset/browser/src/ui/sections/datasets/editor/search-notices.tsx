/**
 * What a search, a filter or a sort that owns the grid says when its answer is not rows: that it
 * failed, or that nothing matched.
 */
import { Button, HStack, Text } from "@langwatch/design-system/primitives";

import {
  CLEAR_FILTERS_LABEL,
  CLEAR_SORT_LABEL,
  FILTER_FAILED_MESSAGE,
  NO_FILTER_MATCHES_MESSAGE,
  noSearchMatchesMessage,
  searchFailedMessage,
  SORT_FAILED_MESSAGE,
} from "../../../../model/dataset-editor-copy.ts";

/** Once the read settles the grid alone would read as an empty dataset, so say why it is. */
export function SearchNotices({
  activeSearch,
  hasColumnFilters,
  onClearFilters,
  hasSort,
  onClearSort,
  clearDisabled,
  hasSearchFailed,
  isSettled,
  rowCount,
}: {
  activeSearch: string | undefined;
  hasColumnFilters: boolean;
  onClearFilters: () => void;
  hasSort: boolean;
  onClearSort: () => void;
  clearDisabled: boolean;
  hasSearchFailed: boolean;
  isSettled: boolean;
  rowCount: number;
}) {
  if (!activeSearch && !hasColumnFilters) {
    if (!hasSort || !hasSearchFailed) return null;
    return (
      <HStack gap={2} paddingX={3} paddingY={4} data-testid="dataset-sort-failed">
        <Text textStyle="bodySm" color="fg.muted">
          {SORT_FAILED_MESSAGE}
        </Text>
        <Button size="xs" variant="plain" disabled={clearDisabled} onClick={onClearSort}>
          {CLEAR_SORT_LABEL}
        </Button>
      </HStack>
    );
  }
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
