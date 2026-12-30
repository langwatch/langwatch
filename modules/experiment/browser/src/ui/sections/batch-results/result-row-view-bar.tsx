/**
 * The filter bar above the results table: "+ Filter" picks a column (or the "Any check failed"
 * preset) and then its condition, each active filter and the sort show as removable chips, then
 * how many rows the view keeps and "Clear all". Every filter lives in the one row view.
 */
import { Chip } from "@langwatch/design-system/chip";
import {
  PopoverBody,
  PopoverContent,
  PopoverRoot,
  PopoverTrigger,
} from "@langwatch/design-system/popover";
import { Button, HStack, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import { ChevronLeft, CircleX, Plus } from "lucide-react";
import { useState } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import type { FilterableColumn } from "../../../model/batch-evaluation-results.filter-columns.ts";
import {
  ANY_CHECK_FAILED,
  describeFilter,
  describeSort,
  filterKeyOf,
  isViewActive,
  type ResultColumn,
  type ResultFilter,
} from "../../../model/batch-evaluation-results.row-view.ts";
import { FieldLabel } from "./result-column-fields.tsx";
import { EvaluatorFilterForm, FilterForm } from "./result-column-filter-form.tsx";

type ResultRowViewBarProps = {
  rowView: ResultRowViewControls;
  shownRows: number;
  totalRows: number;
  columnName: (column: ResultColumn) => string;
  /** What "+ Filter" offers; without it the bar shows only the chips and the count. */
  columns?: FilterableColumn[];
};

const GROUPS = ["Dataset", "Outputs", "Checks"] as const;

/** The column list of "+ Filter", headed by the "Any check failed" preset. */
const ColumnPicker = ({
  columns,
  anyFailedOn,
  onPick,
  onAnyFailed,
}: {
  columns: FilterableColumn[];
  anyFailedOn: boolean;
  onPick: (column: FilterableColumn) => void;
  onAnyFailed: () => void;
}) => (
  <VStack align="stretch" gap={2} maxHeight="360px" overflowY="auto">
    <VStack align="stretch" gap={0.5}>
      <FieldLabel>Quick filters</FieldLabel>
      <Button
        size="xs"
        variant="ghost"
        justifyContent="flex-start"
        disabled={anyFailedOn}
        onClick={onAnyFailed}
        data-testid="filter-preset-any-failed"
      >
        <CircleX size={14} /> Any check failed
      </Button>
    </VStack>
    {GROUPS.map((group) => {
      const inGroup = columns.filter((column) => column.group === group);
      if (inGroup.length === 0) return null;
      return (
        <VStack key={group} align="stretch" gap={0.5}>
          <FieldLabel>{group}</FieldLabel>
          {inGroup.map((column) => (
            <Button
              key={column.key}
              size="xs"
              variant="ghost"
              justifyContent="flex-start"
              onClick={() => onPick(column)}
              data-testid={`filter-pick-${column.key}`}
            >
              <Text truncate>{column.label}</Text>
            </Button>
          ))}
        </VStack>
      );
    })}
  </VStack>
);

/** The condition form for the picked column. */
const PickedColumnForm = ({
  picked,
  rowView,
  onBack,
  onDone,
}: {
  picked: FilterableColumn;
  rowView: ResultRowViewControls;
  onBack: () => void;
  onDone: () => void;
}) => (
  <VStack align="stretch" gap={2}>
    <HStack gap={1}>
      <Button size="2xs" variant="ghost" onClick={onBack} aria-label="Back to the columns">
        <ChevronLeft size={14} />
      </Button>
      <Text textStyle="sm" fontWeight="medium" truncate>
        {picked.label}
      </Text>
    </HStack>
    {picked.evaluator && picked.column.kind === "evaluator" ? (
      <EvaluatorFilterForm
        targetId={picked.column.targetId}
        evaluator={picked.evaluator}
        rowView={rowView}
        onDone={onDone}
      />
    ) : (
      <FilterForm
        label={picked.label}
        column={picked.column}
        evaluators={[]}
        rated={!!picked.rated}
        rowView={rowView}
        onDone={onDone}
      />
    )}
  </VStack>
);

const AddFilterButton = ({
  columns,
  rowView,
}: {
  columns: FilterableColumn[];
  rowView: ResultRowViewControls;
}) => {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<FilterableColumn | null>(null);
  const close = () => {
    setOpen(false);
    setPicked(null);
  };
  const anyFailedOn = rowView.view.filters.some((f) => f.type === "anyFailed");
  return (
    <PopoverRoot
      open={open}
      onOpenChange={(details: { open: boolean }) => (details.open ? setOpen(true) : close())}
      positioning={{ placement: "bottom-start" }}
      lazyMount
      unmountOnExit
    >
      <PopoverTrigger asChild>
        <Button size="xs" variant="outline" data-testid="add-result-filter">
          <Plus size={14} /> Filter
        </Button>
      </PopoverTrigger>
      <PopoverContent width="300px" data-testid="add-result-filter-popover">
        <PopoverBody padding={3}>
          {picked ? (
            <PickedColumnForm
              picked={picked}
              rowView={rowView}
              onBack={() => setPicked(null)}
              onDone={close}
            />
          ) : (
            <ColumnPicker
              columns={columns}
              anyFailedOn={anyFailedOn}
              onPick={setPicked}
              onAnyFailed={() => {
                rowView.setFilter(ANY_CHECK_FAILED);
                close();
              }}
            />
          )}
        </PopoverBody>
      </PopoverContent>
    </PopoverRoot>
  );
};

const chipLabelOf = (
  filter: ResultFilter,
  columnName: (column: ResultColumn) => string,
): { label: string; value: string } =>
  filter.type === "anyFailed"
    ? { label: "Rows", value: describeFilter(filter) }
    : { label: columnName(filter.column), value: describeFilter(filter) };

export const ResultRowViewBar = ({
  rowView,
  shownRows,
  totalRows,
  columnName,
  columns,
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
      {columns && <AddFilterButton columns={columns} rowView={rowView} />}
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
      {view.filters.map((filter) => {
        const { label, value } = chipLabelOf(filter, columnName);
        return (
          <Chip
            key={filterKeyOf(filter)}
            tone="blue"
            label={label}
            value={value}
            ariaLabel={`Remove filter ${label} ${value}`}
            tooltip="Remove filter"
            onClick={() => rowView.clearFilter(filter)}
          />
        );
      })}
      {isViewActive(view) && (
        <Button size="2xs" variant="ghost" onClick={rowView.clearAll}>
          Clear all
        </Button>
      )}
      <Spacer />
      <Text textStyle="xs" color="fg.muted" data-testid="result-row-count">
        {shownRows === totalRows
          ? `${totalRows} ${totalRows === 1 ? "row" : "rows"}`
          : `${shownRows} of ${totalRows} rows`}
      </Text>
    </HStack>
  );
};
