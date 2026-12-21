/**
 * SingleRunTable - Table component for displaying a single evaluation run
 */

import { ColumnHeader } from "@langwatch/design-system/column-header";
import { ColumnTypeIcon } from "@langwatch/design-system/column-type-icon";
import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { createColumnHelper, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Swords } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import {
  type RowFocusRequest,
  useFocusedRow,
} from "../../../behavior/batch-evaluation-results/use-focused-row.ts";
import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import { useResultFeedbackHandle } from "../../../behavior/result-feedback-context.ts";
import { filterableColumnsOf } from "../../../model/batch-evaluation-results.filter-columns.ts";
import {
  DEFAULT_ROW_HEIGHT,
  ESTIMATED_ROW_HEIGHT_PX,
  type RowHeight,
} from "../../../model/batch-evaluation-results.row-height.ts";
import { viewRunRows } from "../../../model/batch-evaluation-results.row-selection.ts";
import {
  type ResultColumn,
  evaluatorsOfTarget,
} from "../../../model/batch-evaluation-results.row-view.ts";
import {
  passRateText,
  repetitionLabel,
  repetitionOf,
  runRepeatExplanation,
  type RowPassRate,
} from "../../../model/batch-evaluation-results.run-repeat.ts";
import { TableSkeleton } from "../../elements/batch-results/table-skeleton.tsx";
import {
  type BatchTargetAggregate,
  computeAllBatchAggregates,
} from "../batch-evaluation-results.aggregates.ts";
import {
  type BatchComparisonColumn,
  type BatchDatasetColumn,
  type BatchEvaluationData,
  type BatchResultRow,
  type BatchTargetColumn,
  rowsInRun,
} from "../batch-evaluation-results.types.ts";
import { BatchTargetCell } from "./batch-target-cell.tsx";
import { BatchTargetHeader } from "./batch-target-header.tsx";
import { ComparisonWinnerCell } from "./comparison-winner-cell.tsx";
import { ExpandableDatasetCell } from "./expandable-dataset-cell.tsx";
import {
  type DescribeBatchCellFailure,
  cellPictureUrl,
  type RenderBatchEvaluatorResult,
  type RenderDatasetImage,
  type RenderResultFeedback,
  type RenderTracePeek,
} from "./presentation.tsx";
import { ResultColumnControl } from "./result-column-control.tsx";
import { ResultColumnSortLabel } from "./result-column-sort-label.tsx";
import { EvaluatorQuickFilters } from "./result-evaluator-quick-filters.tsx";
import { ResultRowViewBar } from "./result-row-view-bar.tsx";
import {
  calculateMinTableWidth,
  getTableStyles,
  inferColumnType,
  renderColumnTemplate,
} from "./table-utils.ts";

type SingleRunTableProps = {
  /** Transformed batch evaluation data */
  data: BatchEvaluationData | null;
  /** Loading state */
  isLoading?: boolean;
  /** Hidden column names */
  hiddenColumns?: Set<string>;
  /** Target colors for when X-axis is "target" in charts */
  targetColors?: Record<string, string>;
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
  describeFailure?: DescribeBatchCellFailure;
  renderEvaluatorResult?: RenderBatchEvaluatorResult;
  renderTracePeek?: RenderTracePeek;
  renderFeedback?: RenderResultFeedback;
  onOpenTrace?: (traceId: string) => void;
  renderDatasetImage?: RenderDatasetImage;
  /** Sort and filter state; absent draws the rows as the run holds them, with no controls. */
  rowView?: ResultRowViewControls;
  /** A row to scroll to and highlight for a moment, such as a dot clicked on the metrics strip. */
  focusRow?: RowFocusRequest | null;
  /** The table is done with `focusRow`, so the page can drop it. */
  onFocusRowHandled?: () => void;
};

// Column helper for type-safe column definitions
const columnHelper = createColumnHelper<BatchResultRow>();

type BuildColumnsOptions = {
  datasetColumns: BatchDatasetColumn[];
  targetColumns: BatchTargetColumn[];
  comparisonColumns: BatchComparisonColumn[];
  aggregatesMap: Map<string, BatchTargetAggregate>;
  rows: BatchResultRow[];
  hiddenColumns: Set<string>;
  showOutputs: boolean;
  showEvaluations: boolean;
  showCostAndLatency: boolean;
  rowHeight: RowHeight;
  targetColors?: Record<string, string>;
  describeFailure?: DescribeBatchCellFailure;
  renderEvaluatorResult?: RenderBatchEvaluatorResult;
  renderTracePeek?: RenderTracePeek;
  renderFeedback?: RenderResultFeedback;
  onOpenTrace?: (traceId: string) => void;
  renderDatasetImage?: RenderDatasetImage;
  /** How many times the run repeated every dataset row; absent ran each once. */
  repeat?: number | undefined;
  rowPassRates?: Map<string, RowPassRate> | undefined;
  rowView?: ResultRowViewControls;
};

/** Infer a dataset column's type from its first non-null value. */
const inferDatasetColumnType = ({
  rows,
  columnName,
}: {
  rows: BatchResultRow[];
  columnName: string;
}): string => {
  for (const row of rows) {
    const value = row.datasetEntry[columnName];
    if (value !== null && value !== undefined) {
      return inferColumnType(value);
    }
  }
  return "string";
};

/** A repeated run's dataset row pass rate, one line per target when it ran several. */
const RowPassRateCell = ({
  datasetRow,
  targetColumns,
  rowPassRates,
}: {
  datasetRow: number;
  targetColumns: BatchTargetColumn[];
  rowPassRates: Map<string, RowPassRate>;
}) => (
  <VStack align="start" gap={0} data-testid={`row-pass-rate-${datasetRow}`}>
    {targetColumns.map((target) => (
      <Text key={target.id} textStyle="caption" whiteSpace="nowrap" truncate maxWidth="full">
        {targetColumns.length > 1 ? `${target.displayName ?? target.name}: ` : ""}
        {passRateText(rowPassRates.get(`${datasetRow}:${target.id}`))}
      </Text>
    ))}
  </VStack>
);

/**
 * The row number column, and for a repeated run the pass rate column: such a run numbers each
 * row by its dataset row and repetition.
 */
const rowNumberColumns = ({
  targetColumns,
  repeat,
  rowPassRates,
}: {
  targetColumns: BatchTargetColumn[];
  repeat?: number;
  rowPassRates?: Map<string, RowPassRate>;
}) => {
  const rowNumber = columnHelper.display({
    id: "rowNumber",
    header: "",
    size: repeat ? 56 : 32,
    cell: ({ row }) => (
      <Text
        textStyle="caption"
        color="fg.muted"
        textAlign="right"
        paddingRight={1}
        whiteSpace="nowrap"
        data-testid={repeat ? `run-row-repetition-${row.original.index}` : undefined}
      >
        {repeat ? repetitionLabel({ index: row.original.index, repeat }) : row.original.index + 1}
      </Text>
    ),
  });
  if (!repeat || !rowPassRates) return [rowNumber];
  const passRate = columnHelper.display({
    id: "rowPassRate",
    header: () => (
      <Text textStyle="caption" fontWeight="medium" title={runRepeatExplanation(repeat)}>
        Pass rate
      </Text>
    ),
    size: targetColumns.length > 1 ? 160 : 90,
    cell: ({ row }) => (
      <RowPassRateCell
        datasetRow={repetitionOf({ index: row.original.index, repeat }).datasetRow}
        targetColumns={targetColumns}
        rowPassRates={rowPassRates}
      />
    ),
  });
  return [rowNumber, passRate];
};

/**
 * Build columns for single run mode.
 * A `header` or `cell` template is called, not mounted: no hooks in it.
 */
const buildColumns = ({
  datasetColumns,
  targetColumns,
  comparisonColumns,
  aggregatesMap,
  rows,
  hiddenColumns,
  showOutputs,
  showEvaluations,
  showCostAndLatency,
  rowHeight,
  targetColors,
  describeFailure,
  renderEvaluatorResult,
  renderTracePeek,
  renderFeedback,
  onOpenTrace,
  renderDatasetImage,
  repeat,
  rowPassRates,
  rowView,
}: BuildColumnsOptions) => {
  // Evaluator ids whose per-row chip is redundant with the dedicated Winner
  // column below — the generic `EvaluatorResultChip` renders the comparison
  // verdict as `<target_XYZ> 1.00`, which reads as noise to users (dogfood
  // report). Suppressing them in the target cell keeps the Winner column
  // the single source of the comparison result.
  const comparisonEvaluatorIds = new Set(comparisonColumns.map((p) => p.evaluatorId));
  const columns = [];

  columns.push(...rowNumberColumns({ targetColumns, repeat, rowPassRates }));

  // Dataset columns with type icons (skip hidden columns)
  for (const col of datasetColumns) {
    if (hiddenColumns.has(col.name)) continue;

    const columnType = inferDatasetColumnType({ rows, columnName: col.name });

    columns.push(
      columnHelper.accessor((row) => row.datasetEntry[col.name], {
        id: `dataset_${col.name}`,
        header: () => (
          <ColumnHeader
            controls={
              rowView && (
                <ResultColumnControl
                  label={col.name}
                  column={{ kind: "dataset", column: col.name }}
                  rowView={rowView}
                />
              )
            }
          >
            <ColumnTypeIcon type={columnType} />
            <ResultColumnSortLabel
              label={col.name}
              column={{ kind: "dataset", column: col.name }}
              rowView={rowView}
            >
              <Text textStyle="label" truncate>
                {col.name}
              </Text>
            </ResultColumnSortLabel>
          </ColumnHeader>
        ),
        size: 210,
        minSize: 150,
        cell: ({ getValue }) => {
          const value = getValue();

          // Check each cell for a picture regardless of column type.
          const imageUrl = cellPictureUrl(value);
          if (imageUrl) {
            return renderDatasetImage?.({ src: imageUrl }) ?? <Text>{imageUrl}</Text>;
          }

          // Use expandable cell for text content
          return (
            <ExpandableDatasetCell value={value} columnName={col.name} rowHeight={rowHeight} />
          );
        },
      }),
    );
  }

  // Map each comparison column-target to its detected metadata so we
  // can render the winner cell (badge + winning output + reasoning) INSIDE
  // the comparison column's own cell — the user wants everything in one
  // place, not split across a target column and a trailing Winner column.
  const comparisonByTargetId = new Map(comparisonColumns.map((p) => [p.evaluatorId, p]));

  // Target columns with headers that include summary.
  // Skip a column entirely when no target field is shown — unless it hosts
  // a comparison verdict (Winner cell), which is independent of the field
  // toggles and would otherwise vanish along with them, silently dropping
  // the comparison result.
  const showTargetColumns = showOutputs || showEvaluations || showCostAndLatency;
  for (const targetCol of targetColumns) {
    const comparisonMeta = comparisonByTargetId.get(targetCol.id);
    if (!showTargetColumns && !comparisonMeta) continue;
    const aggregates = aggregatesMap.get(targetCol.id) ?? null;
    const targetColor = targetColors?.[targetCol.id];
    const renderTargetEvaluatorResult: RenderBatchEvaluatorResult | undefined =
      rowView && renderEvaluatorResult
        ? ({ result }) =>
            renderEvaluatorResult({
              result,
              actions: (
                <EvaluatorQuickFilters rowView={rowView} targetId={targetCol.id} result={result} />
              ),
            })
        : renderEvaluatorResult;

    columns.push(
      columnHelper.accessor((row) => row.targets[targetCol.id], {
        id: `target_${targetCol.id}`,
        header: () => (
          <BatchTargetHeader
            target={targetCol}
            aggregates={aggregates}
            colorIndicator={targetColor}
            sortName={(name) => (
              <ResultColumnSortLabel
                label={targetCol.displayName ?? targetCol.name}
                column={{ kind: "target", targetId: targetCol.id }}
                rowView={rowView}
              >
                {name}
              </ResultColumnSortLabel>
            )}
            controls={
              rowView && (
                <ResultColumnControl
                  label={targetCol.displayName ?? targetCol.name}
                  column={{ kind: "target", targetId: targetCol.id }}
                  evaluators={evaluatorsOfTarget({ rows, targetId: targetCol.id })}
                  rated={!!renderFeedback}
                  rowView={rowView}
                />
              )
            }
          />
        ),
        size: 300,
        minSize: 200,
        cell: ({ getValue, row }) => {
          const targetOutput = getValue();
          // Comparison column-target cell: render the dedicated Winner cell
          // (badge + winning output + reasoning) instead of the generic
          // target output. That keeps everything the reader wants in one
          // column so they don't need to scroll to a trailing Winner column.
          if (comparisonMeta) {
            return (
              <ComparisonWinnerCell
                column={comparisonMeta}
                verdict={comparisonMeta.verdictsByRow[row.original.index]}
                targetColors={targetColors}
              />
            );
          }
          if (!targetOutput) {
            return (
              <Text textStyle="bodySm" color="fg.subtle">
                -
              </Text>
            );
          }
          return (
            <BatchTargetCell
              targetOutput={targetOutput}
              isEvaluator={targetCol.type === "evaluator"}
              suppressedEvaluatorIds={comparisonEvaluatorIds}
              showOutput={showOutputs}
              showEvaluations={showEvaluations}
              showCostAndLatency={showCostAndLatency}
              rowHeight={rowHeight}
              describeFailure={describeFailure}
              renderEvaluatorResult={renderTargetEvaluatorResult}
              renderTracePeek={renderTracePeek}
              onOpenTrace={onOpenTrace}
              rowIndex={row.original.index}
              renderFeedback={renderFeedback}
            />
          );
        },
      }),
    );
  }

  // A comparison wired as an evaluator chip rather than as its own column has
  // no target column to render its verdict inside, and its chip is suppressed
  // above. Without a trailing Winner column the verdict would be invisible.
  for (const column of trailingComparisonColumns(comparisonColumns, targetColumns)) {
    columns.push(
      columnHelper.display({
        id: `comparison_${column.evaluatorId}`,
        header: () => (
          <HStack gap={1.5}>
            <Swords size={14} />
            <Text textStyle="caption" fontWeight="semibold">
              {column.name}
            </Text>
          </HStack>
        ),
        size: 240,
        minSize: 200,
        cell: ({ row }) => (
          <ComparisonWinnerCell
            column={column}
            verdict={column.verdictsByRow[row.original.index]}
            targetColors={targetColors}
          />
        ),
      }),
    );
  }

  return columns;
};

/**
 * Comparison columns that need a Winner column of their own — i.e. those that
 * are not already rendered inside a matching target column.
 */
export const trailingComparisonColumns = (
  comparisonColumns: BatchComparisonColumn[],
  targetColumns: BatchTargetColumn[],
): BatchComparisonColumn[] => {
  const targetIds = new Set(targetColumns.map((t) => t.id));
  return comparisonColumns.filter((c) => !targetIds.has(c.evaluatorId));
};

/** Minimum table width over the columns this run draws. */
const minTableWidthOf = ({
  data,
  hiddenColumns,
  showTargetColumns,
}: {
  data: BatchEvaluationData;
  hiddenColumns: Set<string>;
  showTargetColumns: boolean;
}): number => {
  const datasetColCount = data.datasetColumns.filter((c) => !hiddenColumns.has(c.name)).length;
  // A target column that hosts no comparison verdict collapses away with every field hidden.
  const comparisonTargetIds = new Set((data.comparisonColumns ?? []).map((p) => p.evaluatorId));
  const targetColCount = showTargetColumns
    ? data.targetColumns.length
    : data.targetColumns.filter((t) => comparisonTargetIds.has(t.id)).length;
  // Only comparisons with a trailing column of their own add width.
  const comparisonColCount = trailingComparisonColumns(
    data.comparisonColumns ?? [],
    data.targetColumns,
  ).length;
  return calculateMinTableWidth(datasetColCount, targetColCount, comparisonColCount);
};

/** A column's name as the filter chips show it. */
const columnNameOf = ({
  data,
  column,
}: {
  data: BatchEvaluationData;
  column: ResultColumn;
}): string => {
  if (column.kind === "row") return "Rows";
  if (column.kind === "dataset") return column.column;
  const target = data.targetColumns.find((t) => t.id === column.targetId);
  const targetName = target?.displayName ?? target?.name ?? column.targetId;
  if (column.kind === "target") return targetName;
  if (column.kind === "rating") return `${targetName} rating`;
  const evaluatorName =
    data.evaluatorNames[`${column.targetId}:${column.evaluatorId}`] ??
    data.evaluatorNames[column.evaluatorId] ??
    column.evaluatorId;
  return data.targetColumns.length > 1 ? `${targetName} ${evaluatorName}` : evaluatorName;
};

/** A row's dataset index, and whether another part of the page just took the reader to it. */
const rowMarksOf = ({
  index,
  highlightedRow,
}: {
  index: number;
  highlightedRow: number | null;
}) => ({
  "data-row-index": index,
  "data-highlighted": highlightedRow === index ? "true" : undefined,
});

export function SingleRunTable({
  data,
  isLoading,
  hiddenColumns = new Set(),
  targetColors = {},
  showOutputs = true,
  showEvaluations = true,
  showCostAndLatency = true,
  rowHeight = DEFAULT_ROW_HEIGHT,
  disableVirtualization = false,
  describeFailure,
  renderEvaluatorResult,
  renderTracePeek,
  renderFeedback,
  onOpenTrace,
  renderDatasetImage,
  rowView,
  focusRow,
  onFocusRowHandled,
}: SingleRunTableProps) {
  // Check if target colors should be shown (non-empty means X-axis is "target")
  const showTargetColors = Object.keys(targetColors).length > 0;

  // Compute aggregates for all targets
  const aggregatesMap = useMemo(() => {
    if (!data) return new Map<string, BatchTargetAggregate>();
    return computeAllBatchAggregates(data);
  }, [data]);

  // Build columns from data
  const columns = useMemo(() => {
    if (!data) return [];
    return buildColumns({
      datasetColumns: data.datasetColumns,
      targetColumns: data.targetColumns,
      comparisonColumns: data.comparisonColumns ?? [],
      aggregatesMap,
      rows: data.rows,
      hiddenColumns,
      showOutputs,
      showEvaluations,
      showCostAndLatency,
      rowHeight,
      targetColors: showTargetColors ? targetColors : undefined,
      describeFailure,
      renderEvaluatorResult,
      renderTracePeek,
      renderFeedback,
      onOpenTrace,
      renderDatasetImage,
      repeat: data.repeat,
      rowPassRates: data.rowPassRates,
      rowView,
    });
  }, [
    data,
    aggregatesMap,
    hiddenColumns,
    showOutputs,
    showEvaluations,
    showCostAndLatency,
    rowHeight,
    showTargetColors,
    targetColors,
    describeFailure,
    renderEvaluatorResult,
    renderTracePeek,
    renderFeedback,
    onOpenTrace,
    renderDatasetImage,
    rowView,
  ]);

  // Memoize getCoreRowModel to prevent React scheduling loops
  const coreRowModel = useMemo(() => getCoreRowModel(), []);

  // Memoised by hand: the compiler skips a component that calls `useReactTable`, and the table
  // renders for ever when its data is a new array on every render.
  const runRows = useMemo(() => (data ? rowsInRun(data.rows) : []), [data]);
  const view = rowView?.view;
  const feedback = useResultFeedbackHandle()?.index;
  const heldRows = useMemo(
    () => viewRunRows({ rows: runRows, view, feedback }),
    [runRows, view, feedback],
  );

  // Create table instance
  const table = useReactTable({
    data: heldRows,
    columns,
    getCoreRowModel: coreRowModel,
    // A row is its dataset index: a live run's rows land out of order and move the ones after.
    getRowId: (row) => String(row.index),
    // TanStack pages and expands nothing here, and each reset it makes is one more render.
    autoResetAll: false,
  });

  // State for scroll container - using state triggers re-render when mounted
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);

  // Callback ref to set the scroll container
  const scrollContainerRef = useCallback((node: HTMLDivElement | null) => {
    setScrollContainer(node);
  }, []);

  // Get row count from source data to avoid React scheduling loops
  const rowCount = heldRows.length;

  // Stable callbacks for virtualizer
  const getScrollElement = useCallback(() => scrollContainer, [scrollContainer]);
  const estimatedRowHeight = ESTIMATED_ROW_HEIGHT_PX[rowHeight];
  const estimateSize = useCallback(() => estimatedRowHeight, [estimatedRowHeight]);
  const getItemKey = useCallback(
    (position: number) => heldRows[position]?.index ?? position,
    [heldRows],
  );

  // Set up row virtualization with dynamic measurement
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement,
    estimateSize,
    getItemKey,
    overscan: 10,
    enabled: !!scrollContainer,
    // Enable dynamic measurement - measures actual row heights as they render
    measureElement:
      typeof window !== "undefined"
        ? (element) => element?.getBoundingClientRect().height ?? estimatedRowHeight
        : undefined,
  });
  const highlightedRow = useFocusedRow({
    request: focusRow,
    rows: heldRows,
    scrollToPosition: (position) => rowVirtualizer.scrollToIndex(position, { align: "center" }),
    container: scrollContainer,
    onRowHidden: rowView?.clearFilters,
    onHandled: onFocusRowHandled,
  });
  const rowMarks = (index: number) => rowMarksOf({ index, highlightedRow });

  // Loading state
  if (isLoading) {
    return <TableSkeleton />;
  }

  // Empty state
  if (!data || data.rows.length === 0) {
    return (
      <Box padding={6} textAlign="center">
        <Text color="fg.muted">No results to display</Text>
      </Box>
    );
  }

  const tableStyles = getTableStyles(
    minTableWidthOf({
      data,
      hiddenColumns,
      showTargetColumns: showOutputs || showEvaluations || showCostAndLatency,
    }),
  );
  const virtualRows = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();

  const rows = table.getRowModel().rows;
  const columnCount = table.getAllColumns().length;

  // Calculate padding to maintain scroll position (only when virtualizing)
  const paddingTop = virtualRows[0]?.start ?? 0;
  const paddingBottom = totalSize - (virtualRows[virtualRows.length - 1]?.end ?? totalSize);

  const tableBox = (
    <Box
      ref={scrollContainerRef}
      overflowX="auto"
      overflowY="auto"
      width="100%"
      height="100%"
      flex={1}
      minHeight={0}
      css={tableStyles}
    >
      <table>
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <th key={header.id} style={{ width: `${header.getSize()}px` }}>
                  {header.isPlaceholder
                    ? null
                    : renderColumnTemplate(header.column.columnDef.header, header.getContext())}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={columnCount}>
                <Text color="fg.muted" textAlign="center" padding={4}>
                  No rows match these filters
                </Text>
              </td>
            </tr>
          )}
          {disableVirtualization ? (
            // Test mode: render all rows without virtualization
            rows.map((row) => (
              <tr key={row.id} data-index={row.index} {...rowMarks(row.original.index)}>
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
                const row = rows[virtualRow.index];
                if (!row) return null;
                return (
                  <tr
                    key={row.id}
                    data-index={virtualRow.index}
                    ref={rowVirtualizer.measureElement}
                    {...rowMarks(row.original.index)}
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
      </table>
    </Box>
  );

  if (!rowView) return tableBox;
  return (
    <VStack align="stretch" gap={0} width="100%" height="100%">
      <ResultRowViewBar
        rowView={rowView}
        shownRows={heldRows.length}
        totalRows={runRows.length}
        columnName={(column) => columnNameOf({ data, column })}
        columns={filterableColumnsOf({
          datasetColumns: data.datasetColumns
            .map((column) => column.name)
            .filter((name) => !hiddenColumns.has(name)),
          targets: data.targetColumns.map((target) => ({
            id: target.id,
            name: target.displayName ?? target.name,
          })),
          rows: runRows,
          rated: !!renderFeedback,
        })}
      />
      {tableBox}
    </VStack>
  );
}
