/**
 * ComparisonTable - Table component for comparing multiple evaluation runs.
 */

import { ColumnHeader } from "@langwatch/design-system/column-header";
import { ColumnTypeIcon } from "@langwatch/design-system/column-type-icon";
import { Box, HStack, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import {
  createColumnHelper,
  getCoreRowModel,
  type Row,
  useReactTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import { filterableColumnsOf } from "../../../model/batch-evaluation-results.filter-columns.ts";
import {
  DEFAULT_ROW_HEIGHT,
  ESTIMATED_ROW_HEIGHT_PX,
  type RowHeight,
} from "../../../model/batch-evaluation-results.row-height.ts";
import {
  bucketByGroup,
  viewComparisonPositions,
} from "../../../model/batch-evaluation-results.row-selection.ts";
import {
  evaluatorsOfTarget,
  type ResultColumn,
  type ResultRowView,
} from "../../../model/batch-evaluation-results.row-view.ts";
import { DiffCell, type DiffValue } from "../../elements/batch-results/diff-cell.tsx";
import { TableSkeleton } from "../../elements/batch-results/table-skeleton.tsx";
import type {
  BatchDatasetColumn,
  BatchResultRow,
  BatchTargetColumn,
  ComparisonRunData,
} from "../batch-evaluation-results.types.ts";
import { useResultsGrouping } from "../use-results-grouping.ts";
import { BatchTargetCell } from "./batch-target-cell.tsx";
import { ExpandableDatasetCell } from "./expandable-dataset-cell.tsx";
import {
  type DescribeBatchCellFailure,
  type RenderBatchEvaluatorResult,
  type RenderTracePeek,
} from "./presentation.tsx";
import { ResultColumnControl } from "./result-column-control.tsx";
import { ResultColumnSortLabel } from "./result-column-sort-label.tsx";
import { ResultRowViewBar } from "./result-row-view-bar.tsx";
import { calculateMinTableWidth, getTableStyles, renderColumnTemplate } from "./table-utils.ts";

type ComparisonTableProps = {
  /** Comparison data from multiple runs */
  comparisonData: ComparisonRunData[];
  /** Loading state */
  isLoading?: boolean;
  /** Hidden column names */
  hiddenColumns?: Set<string>;
  /** Whether to render target output values (default true) */
  showOutputs?: boolean;
  /** Whether to render evaluator score chips (default true) */
  showEvaluations?: boolean;
  /** Whether to render the cost/latency readout (default true) */
  showCostAndLatency?: boolean;
  /** How much of each cell's collapsed content to show (default "m") */
  rowHeight?: RowHeight;
  /** Disable virtualization (for tests) */
  disableVirtualization?: boolean;
  /**
   * Group rows by this dataset-entry metadata key. `null`/undefined =
   * flat (no grouping). Always controlled: the picker lives in the results
   * toolbar (`GroupRowsButton`), which owns the selection and its URL sync.
   */
  groupBy?: string | null;
  describeFailure?: DescribeBatchCellFailure;
  renderEvaluatorResult?: RenderBatchEvaluatorResult;
  renderTracePeek?: RenderTracePeek;
  onOpenTrace?: (traceId: string) => void;
  /** Sort and filter state; a row is kept when any run's version of it matches. */
  rowView?: ResultRowViewControls;
};

/**
 * Row structure for comparison mode - contains data from multiple runs
 */
type ComparisonRow = {
  index: number;
  datasetEntries: Record<string, Record<string, unknown>>;
  targetsByRun: Record<string, Record<string, BatchResultRow["targets"][string]>>;
  runColors: Record<string, string>;
};

// Column helper for comparison rows
const comparisonColumnHelper = createColumnHelper<ComparisonRow>();

type BuildComparisonColumnsOptions = {
  comparisonData: ComparisonRunData[];
  hiddenColumns: Set<string>;
  showOutputs: boolean;
  showEvaluations: boolean;
  showCostAndLatency: boolean;
  rowHeight: RowHeight;
  describeFailure?: DescribeBatchCellFailure;
  renderEvaluatorResult?: RenderBatchEvaluatorResult;
  renderTracePeek?: RenderTracePeek;
  onOpenTrace?: (traceId: string) => void;
  rowView?: ResultRowViewControls;
};

/** A merged view of all dataset and target columns from all runs, first run wins. */
const mergeRunColumns = (comparisonData: ComparisonRunData[]) => {
  const allDatasetColumns = new Map<string, BatchDatasetColumn>();
  const allTargetColumns = new Map<string, BatchTargetColumn>();

  for (const run of comparisonData) {
    if (!run.data) continue;
    for (const col of run.data.datasetColumns) {
      if (!allDatasetColumns.has(col.name)) {
        allDatasetColumns.set(col.name, col);
      }
    }
    for (const col of run.data.targetColumns) {
      if (!allTargetColumns.has(col.id)) {
        allTargetColumns.set(col.id, col);
      }
    }
  }

  return { allDatasetColumns, allTargetColumns };
};

/**
 * Build columns for comparison mode.
 * A `header` or `cell` template is called, not mounted: no hooks in it.
 */
const buildComparisonColumns = ({
  comparisonData,
  hiddenColumns,
  showOutputs,
  showEvaluations,
  showCostAndLatency,
  rowHeight,
  describeFailure,
  renderEvaluatorResult,
  renderTracePeek,
  onOpenTrace,
  rowView,
}: BuildComparisonColumnsOptions) => {
  const columns = [];
  const { allDatasetColumns, allTargetColumns } = mergeRunColumns(comparisonData);
  const allRows = comparisonData.flatMap((run) => run.data?.rows ?? []);

  // Row number column
  columns.push(
    comparisonColumnHelper.display({
      id: "rowNumber",
      header: "",
      size: 32,
      cell: ({ row }) => (
        <Text textStyle="caption" color="fg.muted" textAlign="right" paddingRight={1}>
          {row.original.index + 1}
        </Text>
      ),
    }),
  );

  // Dataset columns with diff values
  for (const [colName, _col] of allDatasetColumns) {
    if (hiddenColumns.has(colName)) continue;

    columns.push(
      comparisonColumnHelper.accessor((row) => row.datasetEntries, {
        id: `dataset_${colName}`,
        header: () => (
          <ColumnHeader
            controls={
              rowView && (
                <ResultColumnControl
                  label={colName}
                  column={{ kind: "dataset", column: colName }}
                  rowView={rowView}
                />
              )
            }
          >
            <ColumnTypeIcon type="string" />
            <ResultColumnSortLabel
              label={colName}
              column={{ kind: "dataset", column: colName }}
              rowView={rowView}
            >
              <Text textStyle="label" truncate>
                {colName}
              </Text>
            </ResultColumnSortLabel>
          </ColumnHeader>
        ),
        size: 210,
        minSize: 150,
        cell: ({ row }) => {
          const values: DiffValue[] = comparisonData
            .filter((run) => run.data !== null)
            .map((run) => {
              const entry = row.original.datasetEntries[run.runId];
              const value = entry?.[colName];
              return {
                runId: run.runId,
                color: run.color,
                value: (
                  <ExpandableDatasetCell value={value} columnName={colName} rowHeight={rowHeight} />
                ),
              };
            });

          // If all values are the same, just show one (no diff needed)
          const uniqueValues = new Set(
            values.map((v) => {
              const entry = row.original.datasetEntries[v.runId];
              return JSON.stringify(entry?.[colName]);
            }),
          );

          if (uniqueValues.size === 1 && values[0]) {
            return values[0].value;
          }

          return <DiffCell values={values} />;
        },
      }),
    );
  }

  // Target columns with diff values.
  // Skip them entirely when no target field is shown.
  const showTargetColumns = showOutputs || showEvaluations || showCostAndLatency;
  for (const [targetId, targetCol] of showTargetColumns
    ? allTargetColumns
    : new Map<string, BatchTargetColumn>()) {
    columns.push(
      comparisonColumnHelper.accessor((row) => row.targetsByRun, {
        id: `target_${targetId}`,
        header: () => (
          <ColumnHeader
            controls={
              rowView && (
                <ResultColumnControl
                  label={targetCol.displayName ?? targetCol.name}
                  column={{ kind: "target", targetId }}
                  evaluators={evaluatorsOfTarget({ rows: allRows, targetId })}
                  rowView={rowView}
                />
              )
            }
          >
            <ResultColumnSortLabel
              label={targetCol.displayName ?? targetCol.name}
              column={{ kind: "target", targetId }}
              rowView={rowView}
            >
              <Text textStyle="label" truncate>
                {targetCol.displayName ?? targetCol.name}
              </Text>
            </ResultColumnSortLabel>
          </ColumnHeader>
        ),
        size: 300,
        minSize: 200,
        cell: ({ row }) => {
          const values: DiffValue[] = comparisonData
            .filter((run) => run.data !== null)
            .map((run) => {
              const targets = row.original.targetsByRun[run.runId];
              const targetOutput = targets?.[targetId];

              return {
                runId: run.runId,
                color: run.color,
                isLoading: run.isLoading,
                value: targetOutput ? (
                  <BatchTargetCell
                    targetOutput={targetOutput}
                    isEvaluator={targetCol.type === "evaluator"}
                    showOutput={showOutputs}
                    showEvaluations={showEvaluations}
                    showCostAndLatency={showCostAndLatency}
                    rowHeight={rowHeight}
                    describeFailure={describeFailure}
                    renderEvaluatorResult={renderEvaluatorResult}
                    renderTracePeek={renderTracePeek}
                    onOpenTrace={onOpenTrace}
                  />
                ) : (
                  <Text textStyle="bodySm" color="fg.subtle">
                    -
                  </Text>
                ),
              };
            });

          return <DiffCell values={values} />;
        },
      }),
    );
  }

  return columns;
};

/** The comparison rows a view keeps, in its order, as the Export menu also reads them. */
const keptComparisonRows = ({
  comparisonData,
  allComparisonRows,
  view,
}: {
  comparisonData: ComparisonRunData[];
  allComparisonRows: ComparisonRow[];
  view: ResultRowView | undefined;
}): ComparisonRow[] => {
  if (!view) return allComparisonRows;
  const byPosition = new Map(allComparisonRows.map((row) => [row.index, row]));
  return viewComparisonPositions({
    runs: comparisonData.map((run) => run.data?.rows ?? null),
    view,
  })
    .map((position) => byPosition.get(position))
    .filter((row) => row !== undefined);
};

/**
 * Transform comparison data into row format
 */
const buildComparisonRows = (comparisonData: ComparisonRunData[]): ComparisonRow[] => {
  // Find the max row count across all runs
  const maxRows = Math.max(
    0,
    ...comparisonData.filter((run) => run.data !== null).map((run) => run.data!.rows.length),
  );

  const rows: ComparisonRow[] = [];

  for (let i = 0; i < maxRows; i++) {
    const datasetEntries: Record<string, Record<string, unknown>> = {};
    const targetsByRun: Record<string, Record<string, BatchResultRow["targets"][string]>> = {};
    const runColors: Record<string, string> = {};

    for (const run of comparisonData) {
      if (!run.data) continue;
      runColors[run.runId] = run.color;

      const row = run.data.rows[i];
      if (row && !row.notInRun) {
        datasetEntries[run.runId] = row.datasetEntry;
        targetsByRun[run.runId] = row.targets;
      }
    }
    // A position no run holds is padding, not a row; rows keep their dataset index.
    if (Object.keys(datasetEntries).length === 0) continue;

    rows.push({
      index: i,
      datasetEntries,
      targetsByRun,
      runColors,
    });
  }

  return rows;
};

/** Rows bucketed by a dataset column, in the order the export also follows. */
const bucketRowsByGroup = (
  rows: ComparisonRow[],
  groupBy: string,
): { value: string; rows: ComparisonRow[] }[] =>
  bucketByGroup({ items: rows, groupBy, entriesOf: (row) => Object.values(row.datasetEntries) });

type GroupAggregates = Record<
  string, // runId
  Record<string, { mean: number; count: number; evaluatorName: string }>
>;

/** Running sum/count per evaluatorId, before it is turned into a mean. */
type EvaluatorScoreTotals = Map<string, { sum: number; count: number; evaluatorName: string }>;

/** Fold one target's scored evaluator results into the running totals. */
const accumulateTargetScores = (
  totals: EvaluatorScoreTotals,
  target: BatchResultRow["targets"][string],
): void => {
  for (const ev of target.evaluatorResults) {
    if (ev.status === "error" || ev.score === null || ev.score === undefined) continue;
    const slot = totals.get(ev.evaluatorId) ?? {
      sum: 0,
      count: 0,
      evaluatorName: ev.evaluatorName,
    };
    slot.sum += ev.score;
    slot.count += 1;
    totals.set(ev.evaluatorId, slot);
  }
};

const meanScores = (totals: EvaluatorScoreTotals): GroupAggregates[string] => {
  const means: GroupAggregates[string] = {};
  for (const [evaluatorId, slot] of totals) {
    means[evaluatorId] = {
      mean: slot.sum / slot.count,
      count: slot.count,
      evaluatorName: slot.evaluatorName,
    };
  }
  return means;
};

/**
 * Mean evaluator score per (runId, evaluatorId) across the rows in the group.
 * Aggregates from `evaluatorResults` rather than the top-level evaluatorIds list — that
 * field can be V2/V3 keyed and is not needed here since we only display present scores.
 */
const computeGroupAggregates = (
  rowsInGroup: ComparisonRow[],
  comparisonData: ComparisonRunData[],
): GroupAggregates => {
  const result: GroupAggregates = {};
  for (const run of comparisonData) {
    const totals: EvaluatorScoreTotals = new Map();
    for (const row of rowsInGroup) {
      for (const target of Object.values(row.targetsByRun[run.runId] ?? {})) {
        accumulateTargetScores(totals, target);
      }
    }
    result[run.runId] = meanScores(totals);
  }
  return result;
};

/** Per-run mean evaluator scores, shown on the right of a group header. */
const GroupMeanBadges = ({
  value,
  aggregates,
  comparisonData,
}: {
  value: string;
  aggregates: GroupAggregates;
  comparisonData: ComparisonRunData[];
}) => (
  <HStack gap={4} align="start">
    {comparisonData.map((run) => {
      const entries = Object.entries(aggregates[run.runId] ?? {});
      if (entries.length === 0) return null;
      return (
        <VStack key={run.runId} gap={0} align="end">
          {entries.map(([evId, stats]) => (
            <HStack key={evId} gap={1} textStyle="micro" color="fg.muted">
              <Box width="6px" height="6px" borderRadius="full" bg={run.color} />
              <Text>{stats.evaluatorName}</Text>
              <Text
                fontWeight="medium"
                color="fg"
                data-testid={`group-mean-${value}-${run.runId}-${evId}`}
              >
                {stats.mean.toFixed(2)}
              </Text>
            </HStack>
          ))}
        </VStack>
      );
    })}
  </HStack>
);

/** The full-width header row that opens each group's <tbody>. */
const GroupHeaderRow = ({
  value,
  rowCount,
  aggregates,
  comparisonData,
  columnCount,
  collapsed,
  onToggleCollapse,
}: {
  value: string;
  rowCount: number;
  aggregates: GroupAggregates;
  comparisonData: ComparisonRunData[];
  columnCount: number;
  collapsed: boolean;
  onToggleCollapse: (value: string) => void;
}) => (
  <tr data-testid={`group-header-${value}`}>
    <td
      colSpan={columnCount}
      style={{
        background: "var(--chakra-colors-bg-subtle)",
        borderTop: "1px solid var(--chakra-colors-border)",
        borderBottom: "1px solid var(--chakra-colors-border)",
        padding: "6px 8px",
      }}
    >
      <HStack gap={3} align="center">
        <Box
          as="button"
          aria-label={collapsed ? "Expand" : "Collapse"}
          onClick={() => onToggleCollapse(value)}
          data-testid={`group-header-toggle-${value}`}
          textStyle="caption"
          color="fg.muted"
          paddingX={1}
          cursor="pointer"
          display="flex"
          alignItems="center"
        >
          {/* One rotating chevron rather than swapping two glyphs — the
              arrow turns instead of the row flickering between characters. */}
          <ChevronRight
            size={13}
            style={{
              transform: collapsed ? "rotate(0deg)" : "rotate(90deg)",
              transition: "transform 140ms ease",
            }}
          />
        </Box>
        <Text textStyle="bodySm" fontWeight="semibold">
          {value}
        </Text>
        <Text textStyle="caption" color="fg.muted" data-testid={`group-count-${value}`}>
          {rowCount}
          {rowCount === 1 ? " row" : " rows"}
        </Text>
        <Spacer />
        <GroupMeanBadges value={value} aggregates={aggregates} comparisonData={comparisonData} />
      </HStack>
    </td>
  </tr>
);

/** One <tbody> per group: header row plus the group's data rows. */
const GroupSection = ({
  value,
  rows,
  aggregates,
  comparisonData,
  columnCount,
  collapsed,
  onToggleCollapse,
  tableRowByIndex,
}: {
  value: string;
  rows: ComparisonRow[];
  aggregates: GroupAggregates;
  comparisonData: ComparisonRunData[];
  columnCount: number;
  collapsed: boolean;
  onToggleCollapse: (value: string) => void;
  tableRowByIndex: Map<number, Row<ComparisonRow>>;
}) => (
  <tbody data-testid={`group-section-${value}`}>
    <GroupHeaderRow
      value={value}
      rowCount={rows.length}
      aggregates={aggregates}
      comparisonData={comparisonData}
      columnCount={columnCount}
      collapsed={collapsed}
      onToggleCollapse={onToggleCollapse}
    />
    {!collapsed &&
      rows.map((comparisonRow) => {
        const tableRow = tableRowByIndex.get(comparisonRow.index);
        if (!tableRow) return null;
        return (
          <tr key={tableRow.id} data-index={tableRow.index}>
            {tableRow.getVisibleCells().map((cell) => (
              <td key={cell.id} style={{ width: cell.column.getSize() }}>
                {renderColumnTemplate(cell.column.columnDef.cell, cell.getContext())}
              </td>
            ))}
          </tr>
        );
      })}
  </tbody>
);

/**
 * A group-by key only counts if this comparison has it: the value comes from the URL, and
 * a shared `?groupBy=input` into a run without that field would make every row a singleton.
 * Aggregates are computed here, not per render: grouped mode mounts every group at once.
 */
const useGroupedRows = ({
  comparisonRows,
  comparisonData,
  requestedGroupBy,
}: {
  comparisonRows: ComparisonRow[];
  comparisonData: ComparisonRunData[];
  requestedGroupBy: string | null;
}) => {
  const { availableKeys } = useResultsGrouping({ source: "dataset-entry", comparisonData });
  const effectiveGroupBy =
    requestedGroupBy && availableKeys.includes(requestedGroupBy) ? requestedGroupBy : null;
  return useMemo(() => {
    if (!effectiveGroupBy) return null;
    return bucketRowsByGroup(comparisonRows, effectiveGroupBy).map((group) => ({
      ...group,
      aggregates: computeGroupAggregates(group.rows, comparisonData),
    }));
  }, [comparisonRows, effectiveGroupBy, comparisonData]);
};

const useCollapsedGroups = () => {
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const toggleCollapse = useCallback((value: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (!next.delete(value)) next.add(value);
      return next;
    });
  }, []);
  return { collapsedGroups, toggleCollapse };
};

/** A column's name as the filter chips show it. */
const columnNameOf = ({
  column,
  comparisonData,
}: {
  column: ResultColumn;
  comparisonData: ComparisonRunData[];
}): string => {
  if (column.kind === "row") return "Rows";
  if (column.kind === "dataset") return column.column;
  const { allTargetColumns } = mergeRunColumns(comparisonData);
  const target = allTargetColumns.get(column.targetId);
  const targetName = target?.displayName ?? target?.name ?? column.targetId;
  if (column.kind === "target") return targetName;
  if (column.kind === "rating") return `${targetName} rating`;
  const data = comparisonData.find((run) => run.data)?.data;
  const evaluatorName =
    data?.evaluatorNames[`${column.targetId}:${column.evaluatorId}`] ??
    data?.evaluatorNames[column.evaluatorId] ??
    column.evaluatorId;
  return allTargetColumns.size > 1 ? `${targetName} ${evaluatorName}` : evaluatorName;
};

/** What "+ Filter" offers while comparing: every run's columns, without ratings. */
const comparisonFilterColumnsOf = ({
  comparisonData,
  hiddenColumns,
}: {
  comparisonData: ComparisonRunData[];
  hiddenColumns: Set<string>;
}) => {
  const { allDatasetColumns, allTargetColumns } = mergeRunColumns(comparisonData);
  return filterableColumnsOf({
    datasetColumns: [...allDatasetColumns.keys()].filter((name) => !hiddenColumns.has(name)),
    targets: [...allTargetColumns.values()].map((target) => ({
      id: target.id,
      name: target.displayName ?? target.name,
    })),
    rows: comparisonData.flatMap((run) => run.data?.rows ?? []),
    rated: false,
  });
};

/** Minimum table width from the first run with data. */
const minTableWidthOf = ({
  comparisonData,
  hiddenColumns,
  showsTargets,
}: {
  comparisonData: ComparisonRunData[];
  hiddenColumns: Set<string>;
  showsTargets: boolean;
}) => {
  const data = comparisonData.find((run) => run.data !== null)?.data;
  const datasetColCount =
    data?.datasetColumns.filter((c) => !hiddenColumns.has(c.name)).length ?? 0;
  const targetColCount = showsTargets ? (data?.targetColumns.length ?? 0) : 0;
  return calculateMinTableWidth(datasetColCount, targetColCount);
};

/** Padding that keeps the scroll position while virtualizing. */
const virtualPaddingOf = (virtualRows: { start: number; end: number }[], totalSize: number) => {
  const first = virtualRows[0];
  const last = virtualRows[virtualRows.length - 1];
  return {
    paddingTop: first?.start ?? 0,
    paddingBottom: last ? totalSize - last.end : 0,
  };
};

export function ComparisonTable({
  comparisonData,
  isLoading,
  hiddenColumns = new Set(),
  showOutputs = true,
  showEvaluations = true,
  showCostAndLatency = true,
  rowHeight = DEFAULT_ROW_HEIGHT,
  disableVirtualization = false,
  groupBy: requestedGroupBy = null,
  describeFailure,
  renderEvaluatorResult,
  renderTracePeek,
  onOpenTrace,
  rowView,
}: ComparisonTableProps) {
  // Build columns for comparison mode
  const columns = useMemo(() => {
    return buildComparisonColumns({
      comparisonData,
      hiddenColumns,
      showOutputs,
      showEvaluations,
      showCostAndLatency,
      rowHeight,
      describeFailure,
      renderEvaluatorResult,
      renderTracePeek,
      onOpenTrace,
      rowView,
    });
  }, [
    comparisonData,
    hiddenColumns,
    showOutputs,
    showEvaluations,
    showCostAndLatency,
    rowHeight,
    describeFailure,
    renderEvaluatorResult,
    renderTracePeek,
    onOpenTrace,
    rowView,
  ]);

  // Build comparison rows
  const allComparisonRows = useMemo(() => {
    return buildComparisonRows(comparisonData);
  }, [comparisonData]);
  const view = rowView?.view;
  const comparisonRows = useMemo(
    () => keptComparisonRows({ comparisonData, allComparisonRows, view }),
    [comparisonData, allComparisonRows, view],
  );

  // Memoize getCoreRowModel to prevent React scheduling loops
  const coreRowModel = useMemo(() => getCoreRowModel(), []);

  // Create table instance
  const table = useReactTable({
    data: comparisonRows,
    columns,
    getCoreRowModel: coreRowModel,
    // A row is its dataset index: a live run's rows land out of order and move the ones after.
    getRowId: (row) => String(row.index),
    // TanStack pages and expands nothing here, and each reset it makes is one more render.
    autoResetAll: false,
  });

  const { collapsedGroups, toggleCollapse } = useCollapsedGroups();
  const groupedRows = useGroupedRows({ comparisonRows, comparisonData, requestedGroupBy });

  // State for scroll container - using state triggers re-render when mounted
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);

  // Callback ref to set the scroll container
  const scrollContainerRef = useCallback((node: HTMLDivElement | null) => {
    setScrollContainer(node);
  }, []);

  // Get row count from source data to avoid React scheduling loops
  const rowCount = comparisonRows.length;

  // Stable callbacks for virtualizer
  const getScrollElement = useCallback(() => scrollContainer, [scrollContainer]);
  const estimatedRowHeight = ESTIMATED_ROW_HEIGHT_PX[rowHeight];
  const estimateSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight]);
  const getItemKey = useCallback(
    (position: number) => comparisonRows[position]?.index ?? position,
    [comparisonRows],
  );

  // Set up row virtualization with dynamic measurement. Virtualization
  // assumes a flat tbody — when grouping is active we render multiple
  // <tbody> sections, so we skip the virtualizer in that mode.
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement,
    estimateSize,
    getItemKey,
    overscan: 5,
    enabled: !!scrollContainer && !groupedRows,
    measureElement:
      typeof window !== "undefined"
        ? (element) => element?.getBoundingClientRect().height ?? estimatedRowHeight
        : undefined,
  });

  // Loading state
  if (isLoading) {
    return <TableSkeleton />;
  }

  // Empty state
  if (allComparisonRows.length === 0) {
    return (
      <Box padding={6} textAlign="center">
        <Text color="fg.muted">No results to display</Text>
      </Box>
    );
  }

  const minTableWidth = minTableWidthOf({
    comparisonData,
    hiddenColumns,
    showsTargets: showOutputs || showEvaluations || showCostAndLatency,
  });

  const tableStyles = getTableStyles(minTableWidth);
  const virtualRows = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();

  const tableRows = table.getRowModel().rows;
  const columnCount = table.getAllColumns().length;
  // Lookup table-row by original index, so the grouped render can reuse
  // TanStack's column model without rebuilding cells from scratch.
  const tableRowByIndex = new Map(tableRows.map((r) => [r.original.index, r] as const));

  const { paddingTop, paddingBottom } = virtualPaddingOf(virtualRows, totalSize);

  return (
    <VStack align="stretch" width="100%" height="100%" gap={0}>
      {rowView && (
        <ResultRowViewBar
          rowView={rowView}
          shownRows={comparisonRows.length}
          totalRows={allComparisonRows.length}
          columnName={(column: ResultColumn) => columnNameOf({ column, comparisonData })}
          columns={comparisonFilterColumnsOf({ comparisonData, hiddenColumns })}
        />
      )}
      <Box
        ref={scrollContainerRef}
        overflowX="auto"
        overflowY="auto"
        width="100%"
        flex={1}
        minHeight={0}
        css={tableStyles}
      >
        <table>
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th key={header.id} style={{ width: header.getSize() }}>
                    {header.isPlaceholder
                      ? null
                      : renderColumnTemplate(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>

          {comparisonRows.length === 0 && (
            <tbody>
              <tr>
                <td colSpan={columnCount}>
                  <Text color="fg.muted" textAlign="center" padding={4}>
                    No rows match these filters
                  </Text>
                </td>
              </tr>
            </tbody>
          )}
          {groupedRows ? (
            // Grouped mode: one <tbody> per group. Header row spans all
            // columns and carries the per-run mean badges.
            groupedRows.map(({ value, rows, aggregates }) => (
              <GroupSection
                key={value}
                value={value}
                rows={rows}
                aggregates={aggregates}
                comparisonData={comparisonData}
                columnCount={columnCount}
                collapsed={collapsedGroups.has(value)}
                onToggleCollapse={toggleCollapse}
                tableRowByIndex={tableRowByIndex}
              />
            ))
          ) : (
            <tbody>
              {disableVirtualization ? (
                // Test mode: render all rows without virtualization
                tableRows.map((row) => (
                  <tr key={row.id} data-index={row.index}>
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} style={{ width: cell.column.getSize() }}>
                        {renderColumnTemplate(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))
              ) : (
                <>
                  {/* Top padding row to maintain scroll position */}
                  {paddingTop > 0 && (
                    <tr>
                      <td
                        aria-hidden="true"
                        style={{ height: `${paddingTop}px`, padding: 0 }}
                        colSpan={columnCount}
                      />
                    </tr>
                  )}
                  {/* Render only virtualized rows - empty until container is measured */}
                  {virtualRows.map((virtualRow) => {
                    const row = tableRows[virtualRow.index];
                    if (!row) return null;
                    return (
                      <tr
                        key={row.id}
                        data-index={virtualRow.index}
                        ref={rowVirtualizer.measureElement}
                      >
                        {row.getVisibleCells().map((cell) => (
                          <td key={cell.id} style={{ width: cell.column.getSize() }}>
                            {renderColumnTemplate(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                  {/* Bottom padding row to maintain scroll position */}
                  {paddingBottom > 0 && (
                    <tr>
                      <td
                        aria-hidden="true"
                        style={{ height: `${paddingBottom}px`, padding: 0 }}
                        colSpan={columnCount}
                      />
                    </tr>
                  )}
                </>
              )}
            </tbody>
          )}
        </table>
      </Box>
    </VStack>
  );
}
