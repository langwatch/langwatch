import type { ExecutionScope } from "@langwatch/experiment-contract";
/**
 * The workbench's results view: which rows show and in what order once a run has results.
 * Lives in the table's own state, so it is never saved, never undone, and resets on reload.
 */
import {
  createContext,
  useCallback,
  useContext,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  countRowsByVerdict,
  DEFAULT_RESULTS_VIEW,
  failedRowIndices,
  gradingEvaluators,
  hasRunResults,
  isResultsViewActive,
  normaliseResultsView,
  type ResultsView,
  visibleRowIndices,
} from "../../model/experiments-v3/results-view.ts";
import type {
  EvaluationResults,
  EvaluatorConfig,
  TargetConfig,
} from "../../model/experiments-v3/types.ts";
import { useEvaluationsV3Store } from "./use-evaluations-v3-store.ts";

type ExecuteFailedRows = (scope: ExecutionScope) => unknown;

export type ResultsViewApi = {
  view: ResultsView;
  /** Replaces the view; callers pass the whole next view. */
  setView: (view: ResultsView) => void;
  clearView: () => void;
  isActive: boolean;
  hasResults: boolean;
  isRunning: boolean;
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  /** Dataset indices to render, in display order. */
  visibleRows: number[];
  /** Rows by verdict within the view's target and evaluator scope. */
  counts: { all: number; failed: number; passed: number };
  /** Failed rows per target, over the whole dataset. */
  failedByTarget: Record<string, number>;
  /** The shown rows for keyboard stepping, or nothing while every row shows. */
  keyboardRowOrder: number[] | undefined;
  /** Failed rows per evaluator, within the view's target. */
  failedByEvaluator: Record<string, number>;
  /** Reruns the failed rows of a scope: every target, or one target's cells. */
  rerunFailed: (scope: { targetId?: string; evaluatorId?: string }) => void;
  /** Ticks exactly the rows now showing. */
  selectVisibleRows: () => void;
};

export const ResultsViewContext = createContext<ResultsViewApi | null>(null);

/** The results view, or nothing where no table provides one. */
export const useResultsViewContext = (): ResultsViewApi | null => useContext(ResultsViewContext);

/** The frozen order of a view while a run is going, so rows do not jump or vanish. */
type FrozenRows = { key: string; rows: number[] };

export const useResultsView = ({
  targets,
  evaluators,
  results,
  rowCount,
  displayRowCount,
  activeDatasetId,
  execute,
  isExecutionRunning,
}: {
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
  rowCount: number;
  displayRowCount: number;
  activeDatasetId: string;
  execute: ExecuteFailedRows;
  isExecutionRunning: boolean;
}): ResultsViewApi => {
  const [stored, setStored] = useState({ datasetId: activeDatasetId, view: DEFAULT_RESULTS_VIEW });
  const view = useMemo(
    () =>
      stored.datasetId === activeDatasetId
        ? normaliseResultsView({ view: stored.view, targets, evaluators })
        : DEFAULT_RESULTS_VIEW,
    [stored, activeDatasetId, targets, evaluators],
  );
  const setView = useCallback(
    (next: ResultsView) => setStored({ datasetId: activeDatasetId, view: next }),
    [activeDatasetId],
  );
  const clearView = useCallback(() => setView(DEFAULT_RESULTS_VIEW), [setView]);

  const isActive = isResultsViewActive(view);
  const isRunning = (results.executingCells?.size ?? 0) > 0;
  const hasResults = useMemo(() => hasRunResults({ results }), [results]);

  const frozen = useRef<FrozenRows | null>(null);
  const viewKey = JSON.stringify([activeDatasetId, view, rowCount, displayRowCount]);
  const visibleRows = useMemo(() => {
    if (isRunning && isActive && frozen.current?.key === viewKey) return frozen.current.rows;
    const rows = visibleRowIndices({
      view,
      rowCount,
      displayRowCount,
      targets,
      evaluators,
      results,
    });
    frozen.current = { key: viewKey, rows };
    return rows;
  }, [isRunning, isActive, viewKey, view, rowCount, displayRowCount, targets, evaluators, results]);

  const settledResults = useDeferredValue(results);
  const scope = { targetId: view.targetId, evaluatorId: view.evaluatorId };
  const counts = useMemo(
    () => countRowsByVerdict({ targets, evaluators, results: settledResults, rowCount, ...scope }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scope is read field by field
    [targets, evaluators, settledResults, rowCount, view.targetId, view.evaluatorId],
  );
  const failedByTarget = useMemo(
    () =>
      Object.fromEntries(
        targets.map((target) => [
          target.id,
          failedRowIndices({
            targets,
            evaluators,
            results: settledResults,
            rowCount,
            targetId: target.id,
          }).length,
        ]),
      ),
    [targets, evaluators, settledResults, rowCount],
  );

  const failedByEvaluator = useMemo(
    () =>
      Object.fromEntries(
        gradingEvaluators({ evaluators }).map((evaluator) => [
          evaluator.id,
          failedRowIndices({
            targets,
            evaluators,
            results: settledResults,
            rowCount,
            targetId: view.targetId,
            evaluatorId: evaluator.id,
          }).length,
        ]),
      ),
    [targets, evaluators, settledResults, rowCount, view.targetId],
  );

  const rerunFailed = useCallback(
    ({ targetId, evaluatorId }: { targetId?: string; evaluatorId?: string }) => {
      const rowIndices = failedRowIndices({
        targets,
        evaluators,
        results,
        rowCount,
        targetId,
        evaluatorId,
      });
      if (rowIndices.length === 0) return;
      void execute(
        targetId === undefined
          ? { type: "rows", rowIndices }
          : { type: "target-rows", targetIds: [targetId], rowIndices },
      );
    },
    [execute, targets, evaluators, results, rowCount],
  );

  const selectVisibleRows = useCallback(() => {
    const shown = visibleRows.filter((row) => row < rowCount);
    useEvaluationsV3Store.setState((state) => ({
      ui: { ...state.ui, selectedRows: new Set(shown) },
    }));
  }, [visibleRows, rowCount]);

  return useMemo(
    () => ({
      view,
      setView,
      clearView,
      isActive,
      hasResults,
      isRunning: isRunning || isExecutionRunning,
      targets,
      evaluators,
      visibleRows,
      keyboardRowOrder: isActive ? visibleRows : undefined,
      counts,
      failedByTarget,
      failedByEvaluator,
      rerunFailed,
      selectVisibleRows,
    }),
    [
      view,
      setView,
      clearView,
      isActive,
      hasResults,
      isRunning,
      isExecutionRunning,
      targets,
      evaluators,
      visibleRows,
      counts,
      failedByTarget,
      failedByEvaluator,
      rerunFailed,
      selectVisibleRows,
    ],
  );
};
