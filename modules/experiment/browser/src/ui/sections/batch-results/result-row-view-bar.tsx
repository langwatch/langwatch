/**
 * The strip above the results table: the "Failed checks only" switch, how many rows the view
 * keeps, and one chip per active sort or filter, which removes it on click.
 */
import { Chip } from "@langwatch/design-system/chip";
import { Button, HStack, Spacer, Text } from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import {
  describeFilter,
  describeSort,
  filterKeyOf,
  isViewActive,
  type ResultColumn,
} from "../../../model/batch-evaluation-results.row-view.ts";

type ResultRowViewBarProps = {
  rowView: ResultRowViewControls;
  shownRows: number;
  totalRows: number;
  columnName: (column: ResultColumn) => string;
};

export const ResultRowViewBar = ({
  rowView,
  shownRows,
  totalRows,
  columnName,
}: ResultRowViewBarProps) => {
  const { view } = rowView;
  return (
    <HStack
      gap={2}
      paddingX={3}
      paddingY={1.5}
      borderBottom="1px solid"
      borderColor="border.muted"
      flexWrap="wrap"
      data-testid="result-row-view-bar"
    >
      <Switch
        size="sm"
        checked={view.failedOnly}
        onCheckedChange={(details: { checked: boolean }) => rowView.setFailedOnly(details.checked)}
        data-testid="failed-checks-only"
      >
        <Text textStyle="xs">Failed checks only</Text>
      </Switch>
      {view.sort && (
        <Chip
          tone="blue"
          label={columnName(view.sort.column)}
          value={`Sorted by ${describeSort(view.sort)}`}
          ariaLabel={`Stop sorting by ${columnName(view.sort.column)}`}
          tooltip="Stop sorting"
          onClick={() => rowView.setSort(null)}
        />
      )}
      {view.filters.map((filter) => (
        <Chip
          key={filterKeyOf(filter)}
          tone="blue"
          label={columnName(filter.column)}
          value={describeFilter(filter)}
          ariaLabel={`Remove filter ${columnName(filter.column)} ${describeFilter(filter)}`}
          tooltip="Remove filter"
          onClick={() => rowView.clearFilter(filter)}
        />
      ))}
      <Spacer />
      <Text textStyle="xs" color="fg.muted" data-testid="result-row-count">
        {shownRows === totalRows
          ? `${totalRows} ${totalRows === 1 ? "row" : "rows"}`
          : `${shownRows} of ${totalRows} rows`}
      </Text>
      {isViewActive(view) && (
        <Button size="2xs" variant="ghost" onClick={rowView.clearAll}>
          Clear all
        </Button>
      )}
    </HStack>
  );
};
