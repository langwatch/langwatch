import { ListTable } from "@langwatch/design-system/list-table";
import { HStack, Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "react-feather";

import type { ExperimentGroup } from "../../../model/experiments/experiment-list-filter.ts";
import type { ExperimentListRow } from "../../../model/experiments/experiment-list-row.ts";
import { LIST_COLUMN_COUNT } from "./experiment-row-details.tsx";

const EXPERIMENTS_DOCS = [
  {
    kind: "docs",
    label: "How experiments work",
    href: "https://langwatch.ai/docs/evaluations/experiments/overview",
  },
] as const;

/** The rows, their group headings when grouped, and a line when a filter leaves none. */
export function ExperimentListBody({
  groups,
  matching,
  grouped,
  partial,
  collapsed,
  onToggleGroup,
  onClearFilters,
  renderRow,
}: {
  groups: ExperimentGroup[];
  /** Clears search and filters from the empty state. */
  onClearFilters?: () => void;
  matching: ExperimentListRow[];
  grouped: boolean;
  /** More experiments are still being read: counts are so far, and "none" is not final. */
  partial?: boolean;
  collapsed: string[];
  onToggleGroup: (key: string) => void;
  renderRow: (experiment: ExperimentListRow) => ReactNode;
}) {
  return (
    <>
      {matching.length === 0 && !partial && (
        <ListTable.EmptyRow
          columns={LIST_COLUMN_COUNT}
          state="no-results"
          size="block"
          title="No experiments match these filters."
          description="Try another search, or clear the filters to see every experiment."
          next={EXPERIMENTS_DOCS}
          onClearFilters={onClearFilters}
        />
      )}
      {groups.map((group) => (
        <ExperimentGroupRows
          key={group.key || "all"}
          group={group}
          grouped={grouped}
          partial={partial}
          collapsed={collapsed.includes(group.key)}
          onToggleGroup={() => onToggleGroup(group.key)}
          renderRow={renderRow}
        />
      ))}
    </>
  );
}

/** A group's heading row (when grouped) and, unless it is folded away, its experiments. */
function ExperimentGroupRows({
  group,
  grouped,
  partial,
  collapsed,
  onToggleGroup,
  renderRow,
}: {
  group: ExperimentGroup;
  grouped: boolean;
  partial?: boolean;
  collapsed: boolean;
  onToggleGroup: () => void;
  renderRow: (experiment: ExperimentListRow) => ReactNode;
}) {
  return (
    <>
      {grouped && (
        <ListTable.SpanRow columns={LIST_COLUMN_COUNT} band>
          <HStack
            as="button"
            width="full"
            gap={2}
            paddingX={4}
            paddingY={2}
            cursor="pointer"
            textAlign="start"
            aria-expanded={!collapsed}
            onClick={onToggleGroup}
          >
            {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            <Text textStyle="label">{group.key}</Text>
            <Text textStyle="caption" color="fg.muted">
              {group.rows.length} {group.rows.length === 1 ? "experiment" : "experiments"}
              {partial ? " so far" : ""}
            </Text>
          </HStack>
        </ListTable.SpanRow>
      )}
      {!collapsed && group.rows.map(renderRow)}
    </>
  );
}
