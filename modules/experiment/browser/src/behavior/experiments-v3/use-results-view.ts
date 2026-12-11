/**
 * The workbench's results view: which rows show and in what order once a run has results.
 * Lives in the table's own state, so it is never saved, never undone, and resets on reload.
 */
import type { ExecutionScope } from "@langwatch/experiment-contract";
import {
  createContext,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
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
import { keepOnlyShownRows, selectOnlyRows } from "./use-evaluations-v3-store.ts";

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

/** The results from before the run while one goes, so shown rows hold still; live otherwise. */
const useRunStartResults = ({
  results,
  isRunning,
  freezes,
}: {
  results: EvaluationResults;
  isRunning: boolean;
  freezes: boolean;
}): EvaluationResults => {
  // A run clears the cells it reruns in the same update that marks it running.
  // The snapshot is taken after commit, so it is always the last idle results shown.
  const lastIdle = useRef(results);
  useEffect(() => {
    if (!isRunning) lastIdle.current = results;
  }, [results, isRunning]);
  return freezes ? lastIdle.current : results;
};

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
  // A different dataset starts from a clean view, and coming back does not restore the old one.
  if (stored.datasetId !== activeDatasetId) {
    setStored({ datasetId: activeDatasetId, view: DEFAULT_RESULTS_VIEW });
  }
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
  const hasResults = useMemo(
    () => hasRunResults({ results }) || isRunning || isExecutionRunning,
    [results, isRunning, isExecutionRunning],
  );

  const orderResults = useRunStartResults({
    results,
    isRunning,
    freezes: isRunning && isActive,
  });
  const visibleRows = useMemo(
    () =>
      visibleRowIndices({
        view,
        rowCount,
        displayRowCount,
        targets,
        evaluators,
        results: orderResults,
      }),
    [view, rowCount, displayRowCount, targets, evaluators, orderResults],
  );

  // Selection and the focused cell only point at shown rows: a new view or new rows prune them.
  useEffect(() => {
    if (isResultsViewActive(view)) keepOnlyShownRows({ shownRows: visibleRows });
  }, [view, activeDatasetId, visibleRows]);

  const settledResults = useDeferredValue(results);
  const counts = useMemo(
    () =>
      countRowsByVerdict({
        targets,
        evaluators,
        results: settledResults,
        rowCount,
        targetId: view.targetId,
        evaluatorId: view.evaluatorId,
      }),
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
        results: settledResults,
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
    [execute, targets, evaluators, settledResults, rowCount],
  );

  const selectVisibleRows = useCallback(() => {
    selectOnlyRows({ rowIndices: visibleRows.filter((row) => row < rowCount) });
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
