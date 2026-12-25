/**
 * Wrapper components that read from TanStack Table's meta object.
 * These keep column definitions stable by avoiding closures over dynamic data.
 */
import { RawCheckbox as Checkbox } from "@langwatch/design-system/checkbox";
import { toComparisonConfig } from "@langwatch/experiment-contract";
import type { SerializedHandledError } from "@langwatch/handled-error";
import type { HeaderContext } from "@tanstack/react-table";

import { useEvaluationsV3Store } from "../../../behavior/experiments-v3/use-evaluations-v3-store.ts";
import { useResultsViewContext } from "../../../behavior/experiments-v3/use-results-view.ts";
import { useResultFeedbackHandle } from "../../../behavior/result-feedback-context.ts";
import type { TableMeta, TableRowData } from "../../../model/experiments-v3/types.ts";
import { feedbackOfCell } from "../../../model/result-feedback.ts";
import { ComparisonCell } from "./comparison-cell.tsx";
import { TargetCellContent } from "./TargetSection/target-cell.tsx";
import { TargetHeader } from "./TargetSection/target-header.tsx";

/**
 * Checkbox header. It reads the selection from the store: the header context keeps
 * its identity while rows are selected, so table meta would show a stale state.
 */
export const CheckboxHeaderFromMeta = ({
  context,
}: {
  context: HeaderContext<TableRowData, unknown>;
}) => {
  const meta = context.table.options.meta as TableMeta | undefined;
  const selectedRows = useEvaluationsV3Store((state) => state.ui.selectedRows);
  const rowCount = useEvaluationsV3Store((state) => state.getRowCount(state.activeDatasetId));
  const resultsView = useResultsViewContext();
  if (!meta) return null;

  // While a filter is on, the header ticks and counts the rows showing, not the dataset.
  const selection = resultsView
    ? resultsView.selectionState({ selectedRows })
    : {
        all: rowCount > 0 && selectedRows.size === rowCount,
        some: selectedRows.size > 0 && selectedRows.size < rowCount,
      };
  const allSelected = selection.all;
  const partialSelection = selection.some ? "indeterminate" : false;

  return (
    <Checkbox.Root
      checked={allSelected ? true : partialSelection}
      onCheckedChange={() => {
        if (allSelected) {
          meta.clearRowSelection();
        } else if (resultsView?.isActive) {
          resultsView.selectVisibleRows();
        } else {
          meta.selectAllRows(rowCount);
        }
      }}
    >
      <Checkbox.HiddenInput />
      <Checkbox.Control />
    </Checkbox.Root>
  );
};

/**
 * Checkbox cell. Cells keep the identity of their props while selection changes,
 * so it reads its own row's selection from the store rather than from table meta.
 */
export const CheckboxCellFromMeta = ({
  rowIndex,
  tableMeta,
}: {
  rowIndex: number;
  tableMeta: TableMeta | undefined;
}) => {
  const isSelected = useEvaluationsV3Store((state) => state.ui.selectedRows.has(rowIndex));

  if (!tableMeta) return null;

  return (
    <Checkbox.Root
      checked={isSelected}
      onCheckedChange={() => tableMeta.toggleRowSelection(rowIndex)}
      onClick={(e) => e.stopPropagation()}
    >
      <Checkbox.HiddenInput />
      <Checkbox.Control />
    </Checkbox.Root>
  );
};

/**
 * Wrapper component for TargetHeader that reads from table meta.
 * This allows us to have stable column definitions that don't change
 * when target data changes, preventing unnecessary remounts.
 */
export const TargetHeaderFromMeta = ({
  targetId,
  context,
}: {
  targetId: string;
  context: HeaderContext<TableRowData, unknown>;
}) => {
  const meta = context.table.options.meta as TableMeta | undefined;
  const target = meta?.targetsMap.get(targetId);

  if (!target) return null;

  // Check if THIS specific target has any cells being executed
  // Only show running state if there are cells for this target in executingCells
  const isThisTargetRunning = meta?.isExecutionRunning && meta?.isTargetExecuting?.(targetId);

  return (
    <TargetHeader
      target={target}
      onOptimize={meta?.handleOptimizeTarget}
      onEdit={meta?.openTargetEditor}
      onDuplicate={meta?.handleDuplicateTarget}
      onSwitch={meta?.handleSwitchTarget}
      onRemove={meta?.handleRemoveTarget}
      onRun={meta?.handleRunTarget ? () => meta.handleRunTarget?.(targetId) : undefined}
      onStop={meta?.handleStopExecution}
      isRunning={isThisTargetRunning}
    />
  );
};

/**
 * Wrapper component for TargetCellContent that reads from table meta.
 */
export const TargetCellFromMeta = ({
  targetId,
  data,
  rowIndex,
  tableMeta,
}: {
  targetId: string;
  data:
    | {
        output: unknown;
        evaluators: Record<string, unknown>;
        error?: string | null;
        domainError?: SerializedHandledError;
        isLoading?: boolean;
        traceId?: string | null;
        duration?: number | null;
      }
    | undefined;
  rowIndex: number;
  tableMeta: TableMeta | undefined;
}) => {
  const target = tableMeta?.targetsMap.get(targetId);
  const feedbackHandle = useResultFeedbackHandle();
  const resultsView = useResultsViewContext();

  if (!target) return null;

  // Column-style comparison targets render their verdict in place of an
  // output. A legacy pairwise column normalizes to two variants here.
  const comparison = toComparisonConfig(target);
  if (comparison) {
    const variantTargets = comparison.variants.map((id) => tableMeta?.targetsMap.get(id));
    return (
      <ComparisonCell
        result={data?.evaluators?.[target.id]}
        isLoading={tableMeta?.isCellExecuting?.(rowIndex, targetId) ?? data?.isLoading}
        variantTargets={variantTargets}
        onRun={
          tableMeta?.handleRunCell ? () => tableMeta.handleRunCell?.(rowIndex, targetId) : undefined
        }
      />
    );
  }

  return (
    <TargetCellContent
      target={target}
      output={data?.output}
      evaluatorResults={data?.evaluators ?? {}}
      error={data?.error}
      domainError={data?.domainError}
      isLoading={data?.isLoading}
      traceId={data?.traceId}
      duration={data?.duration}
      // Pass a callback to check if a specific evaluator is running
      isEvaluatorRunning={
        tableMeta?.isEvaluatorRunning
          ? (evaluatorId) =>
              tableMeta.isEvaluatorRunning?.(rowIndex, targetId, evaluatorId) ?? false
          : undefined
      }
      row={rowIndex}
      onAddEvaluator={tableMeta?.handleAddEvaluator}
      onRunCell={
        tableMeta?.handleRunCell ? () => tableMeta.handleRunCell?.(rowIndex, targetId) : undefined
      }
      onStopCell={tableMeta?.handleStopExecution}
      onRerunEvaluator={
        tableMeta?.handleRerunEvaluator
          ? (evaluatorId) => tableMeta.handleRerunEvaluator?.(rowIndex, targetId, evaluatorId)
          : undefined
      }
      onRunEvaluatorOnAllRows={
        tableMeta?.handleRunEvaluatorOnAllRows
          ? (evaluatorId) => tableMeta.handleRunEvaluatorOnAllRows?.(targetId, evaluatorId)
          : undefined
      }
      hasAnyTargetOutputs={tableMeta?.hasAnyTargetOutputs?.(targetId) ?? false}
      feedback={
        feedbackHandle
          ? {
              entries: feedbackOfCell({
                index: feedbackHandle.index,
                cell: { rowIndex, targetId, traceId: data?.traceId },
              }),
              categories: feedbackHandle.categories,
              mayRate: feedbackHandle.mayRate,
              // A row rated under a review filter stays shown: it must not leave under the pointer.
              onRate: ({ verdict, comment, category }) => {
                resultsView?.pinRow(rowIndex);
                return feedbackHandle.rate({
                  cell: { rowIndex, targetId, traceId: data?.traceId },
                  verdict,
                  comment,
                  category,
                });
              },
              onRemove: (entry) => {
                resultsView?.pinRow(rowIndex);
                void feedbackHandle.remove(entry);
              },
            }
          : undefined
      }
    />
  );
};
