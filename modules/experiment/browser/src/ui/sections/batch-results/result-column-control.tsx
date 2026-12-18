/**
 * The sort and filter buttons on the right edge of a results column header, always shown. Sort
 * cycles ascending, descending, off; the filter button opens the column's sort and filter form.
 * Both are coloured while they act on the table.
 */
import { ColumnFilterButton, ColumnSortButton } from "@langwatch/design-system/column-header";
import {
  PopoverArrow,
  PopoverBody,
  PopoverContent,
  PopoverRoot,
  PopoverTrigger,
} from "@langwatch/design-system/popover";
import { Separator, VStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import {
  belongsToColumn,
  columnHasFilter,
  nextHeaderSort,
} from "../../../model/batch-evaluation-results.column-filter-draft.ts";
import {
  columnKeyOf,
  describeSort,
  type ResultColumn,
} from "../../../model/batch-evaluation-results.row-view.ts";
import type { ColumnEvaluator } from "./result-column-fields.tsx";
import { FilterForm } from "./result-column-filter-form.tsx";
import { SortSection } from "./result-column-sort.tsx";

type ResultColumnControlProps = {
  /** The column's name, for the buttons' accessible names. */
  label: string;
  column: ResultColumn;
  evaluators?: ColumnEvaluator[];
  /** Whether people's thumbs on this target's outputs can be sorted and filtered here. */
  rated?: boolean;
  rowView: ResultRowViewControls;
};

export const ResultColumnControl = ({
  label,
  column,
  evaluators = [],
  rated = false,
  rowView,
}: ResultColumnControlProps) => {
  const [open, setOpen] = useState(false);
  const sort = rowView.view.sort;
  const ownSort = sort && belongsToColumn({ column, other: sort.column }) ? sort : null;
  const filtered = columnHasFilter({ view: rowView.view, column });
  const key = columnKeyOf(column);

  return (
    <>
      <ColumnSortButton
        direction={ownSort?.direction}
        label={ownSort ? `Sort ${label}: ${describeSort(ownSort)}` : `Sort ${label}`}
        data-testid={`column-sort-${key}`}
        onClick={(e) => {
          e.stopPropagation();
          rowView.setSort(nextHeaderSort({ current: sort, column }));
        }}
      />
      <PopoverRoot
        open={open}
        onOpenChange={(details: { open: boolean }) => setOpen(details.open)}
        positioning={{ placement: "bottom-end" }}
        lazyMount
        unmountOnExit
      >
        <PopoverTrigger asChild>
          <ColumnFilterButton
            active={filtered}
            label={`Filter ${label}${filtered ? " (filtered)" : ""}`}
            data-testid={`column-control-${key}`}
            onClick={(e) => e.stopPropagation()}
          />
        </PopoverTrigger>
        <PopoverContent width="300px" data-testid="column-control-popover">
          <PopoverArrow />
          <PopoverBody padding={3}>
            <VStack align="stretch" gap={3}>
              <SortSection
                label={label}
                column={column}
                evaluators={evaluators}
                rated={rated}
                rowView={rowView}
              />
              <Separator />
              <FilterForm
                label={label}
                column={column}
                evaluators={evaluators}
                rated={rated}
                rowView={rowView}
                onDone={() => setOpen(false)}
              />
            </VStack>
          </PopoverBody>
        </PopoverContent>
      </PopoverRoot>
    </>
  );
};
