/**
 * The workbench's results view: which rows show and in what order once a run has results.
 * Lives in the table's own state, so it is never saved, never undone, and resets on reload.
 */
import { toaster } from "@langwatch/design-system/toaster";
import { createContext, useContext, useDeferredValue, useEffect, useRef, useState } from "react";

import {
  normaliseResultsView,
  visibleRowIndices,
} from "../../model/experiments-v3/results-view-order.ts";
import {
  failedRowRuns,
  RERUN_CONFIRM_ABOVE_CELLS,
  rerunSizeOf,
  type FailedRowRun,
} from "../../model/experiments-v3/results-view-rerun.ts";
import {
  EMPTY_REVIEW_COUNTS,
  emptyCategoryCounts,
  type CategoryCounts,
  type ReviewCounts,
  type Reviewer,
  type ReviewScope,
} from "../../model/experiments-v3/results-view-review.ts";
import {
  summariseResults,
  type ResultsSummary,
} from "../../model/experiments-v3/results-view-verdict.ts";
import {
  DEFAULT_RESULTS_VIEW,
  hasRunResults,
  isResultsViewActive,
  type ResultsView,
} from "../../model/experiments-v3/results-view.ts";
import type {
  EvaluationResults,
  EvaluatorConfig,
  TargetConfig,
} from "../../model/experiments-v3/types.ts";
import { runAndReport, type ExecuteFailedRows } from "./rerun-failed-rows.ts";
import {
  keepOnlyShownRows,
  selectOnlyRows,
  useEvaluationsV3Store,
} from "./use-evaluations-v3-store.ts";
import { useHeldWhile } from "./use-held-while.ts";
import { useReviewScope } from "./use-review-scope.ts";

type RerunScope = { targetId?: string; evaluatorId?: string };

/** What a large rerun would do, with the plan it was worked out from. */
export type PendingRerun = {
  rows: number;
  cells: number;
  plan: { scope: RerunScope; runs: FailedRowRun[]; rowCount: number };
  /** The menu button that opened the question, so focus can go back to it. */
  openerId?: string;
};

export type ResultsViewApi = {
  view: ResultsView;
  /** Replaces the view; callers pass the whole next view. */
  setView: (view: ResultsView) => void;
  clearView: () => void;
  isActive: boolean;
  /** The dataset's real rows, without the empty trailing one. */
  rowCount: number;
  hasResults: boolean;
  isRunning: boolean;
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  /** Dataset indices to render, in display order. */
  visibleRows: number[];
  /** How many shown rows are ticked, for the header checkboxes. */
  selectionState: (args: { selectedRows: Set<number> }) => {
    all: boolean;
    some: boolean;
  };
  /** Rows by verdict within the view's target only, for the Show group. */
  showCounts: { all: number; failed: number; passed: number };
  /** Rows by verdict within the view's target and evaluator scope. */
  counts: { all: number; failed: number; passed: number };
  /** Failed rows per target, over the whole dataset. */
  failedByTarget: Record<string, number>;
  /** The shown rows for keyboard stepping, or nothing while every row shows. */
  keyboardRowOrder: number[] | undefined;
  /** Failed rows per evaluator, within the view's target. */
  failedByEvaluator: Record<string, number>;
  /** Evaluators that produced a numeric score, so a score sort is worth offering. */
  scoredEvaluatorIds: Set<string>;
  /** The same per target, for a menu scoped to one target. */
  scoredByTarget: Record<string, Set<string>>;
  /** People with a verdict on a result in the table, the reader first. */
  reviewers: Reviewer[];
  /** Whether a result in the table has a verdict: with none, review choices are not offered. */
  hasFeedback: boolean;
  /** Rows each review choice would show with the other filters on. */
  reviewCounts: ReviewCounts;
  /** The categories used in the experiment, newest first, to offer in the menu. */
  categories: readonly string[];
  /** Rows each category and No category would show with the other filters on. */
  categoryCounts: CategoryCounts;
  /** Keeps a rated row shown under the review or category until the view changes. */
  pinRow: (rowIndex: number) => void;
  /** Menus report opening and closing; counts are only worked out while one is open. */
  setMenuOpen: (open: boolean) => void;
  /** Reruns the failed rows of a scope: every target, or one target's cells. */
  rerunFailed: (scope: { targetId?: string; evaluatorId?: string }) => void;
  /** A large rerun waiting for the person's yes; nothing is sent until they confirm. */
  pendingRerun: PendingRerun | undefined;
  confirmRerun: () => void;
  cancelRerun: () => void;
  /** Ticks exactly the rows now showing. */
  selectVisibleRows: () => void;
};

const EMPTY_SUMMARY: ResultsSummary = {
  counts: { all: 0, failed: 0, passed: 0 },
  showCounts: { all: 0, failed: 0, passed: 0 },
  failedByTarget: {},
  failedByEvaluator: {},
  scoredEvaluatorIds: new Set(),
  scoredByTarget: {},
  reviewCounts: EMPTY_REVIEW_COUNTS,
  categoryCounts: emptyCategoryCounts(),
};

export const ResultsViewContext = createContext<ResultsViewApi | null>(null);

/** The results view, or nothing where no table provides one. */
export const useResultsViewContext = (): ResultsViewApi | null => useContext(ResultsViewContext);

/** The menus' counts cost a full pass, so they are worked out only while a menu is open. */
const useMenuSummary = ({
  targets,
  evaluators,
  results,
  rowCount,
  targetId,
  evaluatorId,
  feedback,
}: {
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
  rowCount: number;
  targetId?: string;
  evaluatorId?: string;
  feedback: ReviewScope;
}) => {
  const [openMenus, setOpenMenus] = useState(0);
  const setMenuOpen = (open: boolean) =>
    setOpenMenus((count) => Math.max(0, count + (open ? 1 : -1)));
  const summary =
    openMenus > 0
      ? summariseResults({
          targets,
          evaluators,
          results,
          rowCount,
          targetId,
          evaluatorId,
          feedback,
        })
      : EMPTY_SUMMARY;
  return { summary, setMenuOpen };
};

/** Without a view every real row counts; with one, only the rows showing. */
const selectionOf = ({
  selectedRows,
  shownRows,
  rowCount,
}: {
  selectedRows: Set<number>;
  shownRows: number[] | undefined;
  rowCount: number;
}): { all: boolean; some: boolean } => {
  const total = shownRows ? shownRows.length : rowCount;
  const selected = shownRows
    ? shownRows.filter((row) => selectedRows.has(row)).length
    : selectedRows.size;
  return { all: total > 0 && selected === total, some: selected > 0 && selected < total };
};

const NO_PINS = { rowCount: -1, rows: new Set<number>() };

/**
 * The stored view, kept per dataset of an experiment: another one, or coming back, starts clean.
 * The dataset's id alone is not enough: every new experiment's sample data has the same one.
 */
const useStoredView = ({
  activeDatasetId,
  rowCount,
  targets,
  evaluators,
  onViewChange,
}: {
  activeDatasetId: string;
  rowCount: number;
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  onViewChange?: () => void;
}) => {
  const experimentId = useEvaluationsV3Store((state) => state.experimentId);
  const boardKey = `${experimentId ?? ""}|${activeDatasetId}`;
  const fresh = { boardKey, view: DEFAULT_RESULTS_VIEW, pins: NO_PINS };
  const [stored, setStored] = useState(fresh);
  if (stored.boardKey !== boardKey) setStored(fresh);
  // Rows are pinned by position: another number of rows means others sit there.
  else if (stored.pins !== NO_PINS && stored.pins.rowCount !== rowCount) {
    setStored({ ...stored, pins: NO_PINS });
  }
  const view = normaliseResultsView({ view: stored.view, targets, evaluators });
  const setView = (next: ResultsView) => {
    setStored({ boardKey, view: next, pins: NO_PINS });
    onViewChange?.();
  };
  const clearView = () => setView(DEFAULT_RESULTS_VIEW);
  const pinRow = (rowIndex: number) => {
    if (view.review === "any" && view.categories.length === 0 && !view.noCategory) return;
    setStored((now) =>
      now.boardKey === boardKey
        ? { ...now, pins: { rowCount, rows: new Set(now.pins.rows).add(rowIndex) } }
        : now,
    );
  };
  return { view, setView, clearView, pinRow, pinned: stored.pins.rows };
};

/** The board a rerun is planned from, read when asked for, so streamed results are no input. */
const planOf = (scope: RerunScope): { runs: FailedRowRun[]; rowCount: number } => {
  const { targets, evaluators, results, activeDatasetId, getRowCount } =
    useEvaluationsV3Store.getState();
  const rowCount = getRowCount(activeDatasetId);
  return { runs: failedRowRuns({ targets, evaluators, results, rowCount, ...scope }), rowCount };
};

/** One chain of reruns at a time, on the experiment it was started on. */
const useRerunChain = ({
  experimentId,
  setIsChaining,
  execute,
}: {
  experimentId: string | undefined;
  setIsChaining: (isChaining: boolean) => void;
  execute: ExecuteFailedRows;
}) => {
  // Every run of a chain calls the latest `execute`, so it sends what the board holds by then.
  const executeRef = useRef(execute);
  useEffect(() => {
    executeRef.current = execute;
  });
  const startedChain = useRef<symbol>(undefined);
  // A chain left behind on another experiment starts no more runs and holds nothing up here.
  useEffect(() => {
    startedChain.current = undefined;
    setIsChaining(false);
  }, [experimentId, setIsChaining]);
  const startRerun = ({ runs, evaluatorId }: { runs: FailedRowRun[]; evaluatorId?: string }) => {
    // A second confirm or click in the same task must not pay twice.
    if (startedChain.current) return;
    const chain = Symbol("rerun");
    startedChain.current = chain;
    const isCurrent = () => startedChain.current === chain;
    // The chain counts as running between two of its runs too.
    setIsChaining(true);
    const getExecute = () => (isCurrent() ? executeRef.current : async () => undefined);
    void runAndReport({ getExecute, runs, evaluatorId }).finally(() => {
      if (!isCurrent()) return;
      startedChain.current = undefined;
      setIsChaining(false);
    });
  };
  return { startRerun, isRerunStarted: () => startedChain.current !== undefined };
};

/** Reruns the failed rows of a scope over the whole dataset, then reports what changed. */
const useRerunFailed = ({
  activeDatasetId,
  setIsChaining,
  execute,
}: {
  activeDatasetId: string;
  setIsChaining: (isChaining: boolean) => void;
  execute: ExecuteFailedRows;
}) => {
  const [pendingRerun, setPendingRerun] = useState<PendingRerun>();
  const experimentId = useEvaluationsV3Store((state) => state.experimentId);
  // Another experiment or dataset is another board: the question no longer applies.
  useEffect(() => setPendingRerun(undefined), [experimentId, activeDatasetId]);
  const { startRerun, isRerunStarted } = useRerunChain({ experimentId, setIsChaining, execute });
  // The menu is still open as its item is chosen: its button is where focus belongs after.
  const openerOf = () => document.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')?.id;

  const rerunFailed = (scope: RerunScope) => {
    const { runs, rowCount } = planOf(scope);
    if (runs.length === 0) return;
    const size = rerunSizeOf(runs);
    if (size.cells <= RERUN_CONFIRM_ABOVE_CELLS) {
      return startRerun({ runs, evaluatorId: scope.evaluatorId });
    }
    setPendingRerun({ ...size, plan: { scope, runs, rowCount }, openerId: openerOf() });
  };
  const confirmRerun = () => {
    const pending = pendingRerun;
    setPendingRerun(undefined);
    // A second confirm in the same task would read the board the first one already cleared.
    if (!pending || isRerunStarted()) return;
    const { plan } = pending;
    const now = planOf(plan.scope);
    if (now.rowCount === plan.rowCount && JSON.stringify(now.runs) === JSON.stringify(plan.runs)) {
      return startRerun({ runs: now.runs, evaluatorId: plan.scope.evaluatorId });
    }
    // The failures moved while the question stood open: say so, never run the old plan.
    if (now.runs.length === 0) {
      return void toaster.create({
        title: "Nothing left to rerun",
        description: "The failed rows changed while you were deciding.",
        type: "info",
      });
    }
    setPendingRerun({
      ...rerunSizeOf(now.runs),
      plan: { scope: plan.scope, runs: now.runs, rowCount: now.rowCount },
      openerId: pending.openerId,
    });
  };
  const cancelRerun = () => setPendingRerun(undefined);
  return { rerunFailed, pendingRerun, confirmRerun, cancelRerun };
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
  onViewChange,
}: {
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  results: EvaluationResults;
  rowCount: number;
  displayRowCount: number;
  activeDatasetId: string;
  execute: ExecuteFailedRows;
  isExecutionRunning: boolean;
  /** The rows shown are about to be others: the table goes back to its top. */
  onViewChange?: () => void;
}): ResultsViewApi => {
  const { view, setView, clearView, pinRow, pinned } = useStoredView({
    activeDatasetId,
    rowCount,
    targets,
    evaluators,
    onViewChange,
  });

  const isActive = isResultsViewActive(view);
  const isRunning = (results.executingCells?.size ?? 0) > 0;
  // Any run holds the rows, also a single-evaluator rerun that adds no executing cells.
  const [isChaining, setIsChaining] = useState(false);
  const isRunningAny =
    isRunning || (results.runningEvaluators?.size ?? 0) > 0 || isExecutionRunning || isChaining;
  const holdsRows = isRunningAny && isActive;
  const hasResults = hasRunResults({ results }) || isRunning || isExecutionRunning;

  const orderResults = useHeldWhile({ value: results, freezes: holdsRows });
  const { rowsScope, menuScope, reviewers, hasFeedback, categories } = useReviewScope({
    view,
    pinned,
    holdsRows,
    targets,
    results: orderResults,
    rowCount,
  });
  const allRows = Array.from({ length: displayRowCount }, (_, i) => i);
  // An inactive view keeps the same array across streamed results, so consumers do not re-render.
  const visibleRows = isActive
    ? visibleRowIndices({
        view,
        rowCount,
        displayRowCount,
        targets,
        evaluators,
        results: orderResults,
        feedback: rowsScope,
      })
    : allRows;

  // Selection and the focused cell only point at shown rows: a new view or new rows prune them.
  useEffect(() => {
    if (isActive) keepOnlyShownRows({ shownRows: visibleRows });
  }, [isActive, activeDatasetId, visibleRows]);

  const settledResults = useDeferredValue(results);
  const { summary, setMenuOpen } = useMenuSummary({
    targets,
    evaluators,
    results: holdsRows ? orderResults : settledResults,
    rowCount,
    targetId: view.targetId,
    evaluatorId: view.evaluatorId,
    feedback: menuScope,
  });
  const { counts, showCounts, failedByTarget, failedByEvaluator } = summary;
  const { scoredEvaluatorIds, scoredByTarget, reviewCounts, categoryCounts } = summary;

  const { rerunFailed, pendingRerun, confirmRerun, cancelRerun } = useRerunFailed({
    activeDatasetId,
    setIsChaining,
    execute,
  });

  const selectVisibleRows = () => selectOnlyRows({ rowIndices: visibleRows });
  const selectionState = ({ selectedRows }: { selectedRows: Set<number> }) =>
    selectionOf({ selectedRows, shownRows: isActive ? visibleRows : undefined, rowCount });

  return {
    view,
    setView,
    clearView,
    isActive,
    rowCount,
    hasResults,
    isRunning: isRunningAny,
    targets,
    evaluators,
    visibleRows,
    selectionState,
    showCounts,
    keyboardRowOrder: isActive ? visibleRows : undefined,
    counts,
    failedByTarget,
    failedByEvaluator,
    scoredEvaluatorIds,
    scoredByTarget,
    reviewers,
    hasFeedback,
    reviewCounts,
    categories,
    categoryCounts,
    pinRow,
    setMenuOpen,
    rerunFailed,
    pendingRerun,
    confirmRerun,
    cancelRerun,
    selectVisibleRows,
  };
};
