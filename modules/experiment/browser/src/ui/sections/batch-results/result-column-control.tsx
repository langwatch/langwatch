/**
 * The sort and filter button of a results column header. It shows while the header is hovered or
 * focused, and stays shown, tinted, while the column sorts or filters the table.
 */
import {
  PopoverArrow,
  PopoverBody,
  PopoverContent,
  PopoverRoot,
  PopoverTrigger,
} from "@langwatch/design-system/popover";
import { IconButton, Separator, VStack } from "@langwatch/design-system/primitives";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ListFilter } from "lucide-react";
import { useState } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import {
  belongsToColumn,
  columnHasFilter,
} from "../../../model/batch-evaluation-results.column-filter-draft.ts";
import {
  columnKeyOf,
  type ResultColumn,
} from "../../../model/batch-evaluation-results.row-view.ts";
import type { ColumnEvaluator } from "./result-column-fields.tsx";
import { FilterForm } from "./result-column-filter-form.tsx";
import { SortSection } from "./result-column-sort.tsx";

type ResultColumnControlProps = {
  /** The column's name, for the button's accessible name. */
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
  const sorted = !!sort && belongsToColumn({ column, other: sort.column });
  const filtered = columnHasFilter({ view: rowView.view, column });
  const active = sorted || filtered;
  const sortIcon = sort?.direction === "asc" ? ArrowUpNarrowWide : ArrowDownWideNarrow;
  const Icon = sorted ? sortIcon : ListFilter;
  const state = [sorted ? "sorted" : null, filtered ? "filtered" : null].filter(Boolean);

  return (
    <PopoverRoot
      open={open}
      onOpenChange={(details: { open: boolean }) => setOpen(details.open)}
      lazyMount
      unmountOnExit
    >
      <PopoverTrigger asChild>
        <IconButton
          className="column-control"
          data-active={active ? "true" : undefined}
          data-testid={`column-control-${columnKeyOf(column)}`}
          aria-label={`Sort and filter ${label}${state.length > 0 ? ` (${state.join(", ")})` : ""}`}
          size="2xs"
          variant={active ? "subtle" : "ghost"}
          colorPalette={active ? "blue" : "gray"}
          flexShrink={0}
          onClick={(e) => e.stopPropagation()}
        >
          <Icon size={13} />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent width="280px" data-testid="column-control-popover">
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
  );
};
