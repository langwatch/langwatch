import { describeError, showErrorToast } from "@langwatch/browser-host/errors";
import { FetchSSERefusedError, fetchSSE } from "@langwatch/browser-host/fetch-sse";
import { useLentHooks } from "@langwatch/browser-host/lent";
import { toaster } from "@langwatch/browser-host/toaster";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { UpgradeModalToken } from "@langwatch/enterprise-licensing-client";
import {
  type CellId,
  type EvaluationV3Event,
  type ExecutionScope,
  UNNAMED_FAILURE,
  buildExecutionRequest,
  createExecutionCellSet,
} from "@langwatch/experiment-contract";
import type { SerializedHandledError } from "@langwatch/handled-error";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  producedRowsOf,
  resultsAfterRun,
  resultsBeforePartialRun,
} from "../../model/experiments-v3/execution/execution-cells.ts";
import {
  type ResultCell,
  wasFilledByLoad,
} from "../../model/experiments-v3/execution/loaded-cells.ts";
import {
  applyEvaluatorResult,
  applyTargetError,
  applyTargetOutput,
} from "../../model/experiments-v3/execution/results-fold.ts";
import type { EvaluationsV3Store } from "../../model/experiments-v3/types.ts";
import { RUN_NOT_ALLOWED_TITLE } from "../../model/experiments-v3/workbench-access.ts";
import { followExperimentRun } from "./follow-experiment-run.ts";
import { useEvaluationsV3Store } from "./use-evaluations-v3-store.ts";
import { readWorkbenchAccess } from "./use-workbench-access.ts";

// ============================================================================
// Types
// ============================================================================

export type ExecutionStatus = "idle" | "running" | "stopped" | "completed" | "error";

/** How one `execute` call ended: whether its own stream reached `done`, and the rows it ran. */
export type ExecutionOutcome = { completed: boolean; rowIndices: number[] };

const NOT_RUN: ExecutionOutcome = { completed: false, rowIndices: [] };

export type UseExecuteEvaluationReturn = {
  /** Current execution status */
  status: ExecutionStatus;
  /** Run ID of current or last execution */
  runId: string | null;
  /** Progress: completed cells / total cells */
  progress: { completed: number; total: number };
  /** Total cost of execution so far */
  totalCost: number;
  /** Error message if execution failed */
  error: string | null;
  /** Whether an abort request is in progress */
  isAborting: boolean;
  /**
   * Start execution with given scope.
   */
  execute: (
    scope?: ExecutionScope,
    options?: { onRunStarted?: (runId: string) => void },
  ) => Promise<ExecutionOutcome>;
  /** Re-run a single evaluator for a specific cell, using existing target output */
  rerunEvaluator: (rowIndex: number, targetId: string, evaluatorId: string) => Promise<void>;
  /** Run an evaluator on all rows that have existing target outputs */
  runEvaluatorOnAllRows: (targetId: string, evaluatorId: string) => Promise<void>;
  /** Request abort of current execution */
  abort: () => Promise<void>;
  /** Reset state to idle */
  reset: () => void;
};

/**
 * The SSE error frame, in the envelope the error layer already reads.
 */
const asHandledEnvelope = (event: { domainError?: SerializedHandledError; traceId?: string }) => ({
  data: { error: event.domainError, traceId: event.traceId },
});

/** Write one target's output into the store. */
const writeTargetOutput = ({
  rowIndex,
  targetId,
  output,
  metadata,
}: {
  rowIndex: number;
  targetId: string;
  output: unknown;
  metadata?: { cost?: number; duration?: number; traceId?: string };
}): void => {
  useEvaluationsV3Store.setState((state) => ({
    results: applyTargetOutput({
      results: state.results,
      rowIndex,
      targetId,
      output,
      metadata,
      evaluatorIds: state.evaluators.map((evaluator) => evaluator.id),
    }),
  }));
};

/** Write one target's failure into the store. */
const writeTargetError = ({
  rowIndex,
  targetId,
  errorMsg,
  domainError,
}: {
  rowIndex: number;
  targetId: string;
  errorMsg: string;
  domainError?: SerializedHandledError;
}): void => {
  useEvaluationsV3Store.setState((state) => ({
    results: applyTargetError({
      results: state.results,
      rowIndex,
      targetId,
      error: errorMsg,
      domainError,
    }),
  }));
};

/** Write one evaluator's result into the store. */
const writeEvaluatorResult = ({
  rowIndex,
  targetId,
  evaluatorId,
  result,
}: {
  rowIndex: number;
  targetId: string;
  evaluatorId: string;
  result: unknown;
}): void => {
  useEvaluationsV3Store.setState((state) => ({
    results: applyEvaluatorResult({
      results: state.results,
      rowIndex,
      targetId,
      evaluatorId,
      result,
    }),
  }));
};

/** The hook state an execution's events and failures write to. */
type ExecutionSink = {
  setRunId: (runId: string | null) => void;
  setProgress: (progress: { completed: number; total: number }) => void;
  addCost: (cost: number) => void;
  setError: (error: string | null) => void;
  setStatus: (status: ExecutionStatus) => void;
  setIsAborting: (isAborting: boolean) => void;
  setResults: EvaluationsV3Store["setResults"];
};

type EventOf<Type extends EvaluationV3Event["type"]> = Extract<EvaluationV3Event, { type: Type }>;

/**
 * A target's result: the code and the engine's raw string side by side when it
 * failed (the cell shows the registry's copy, never the raw string as headline).
 */
const onTargetResult = (event: EventOf<"target_result">, sink: ExecutionSink): void => {
  if (event.domainError ?? event.error) {
    writeTargetError({
      rowIndex: event.rowIndex,
      targetId: event.targetId,
      errorMsg: event.error ?? UNNAMED_FAILURE,
      domainError: event.domainError,
    });
  } else {
    writeTargetOutput({
      rowIndex: event.rowIndex,
      targetId: event.targetId,
      output: event.output,
      metadata: { cost: event.cost, duration: event.duration, traceId: event.traceId },
    });
  }
  if (event.cost) {
    sink.addCost(event.cost);
  }
};

/**
 * An error frame: a handled code or the unnamed-failure marker. A row's error
 * lands in its evaluator or target cell; anything else fails the run, toasted
 * through `showErrorToast` so the trace id is the copyable error id.
 */
const onErrorEvent = (event: EventOf<"error">, sink: ExecutionSink): void => {
  const envelope = asHandledEnvelope(event);
  const detail = describeError({
    error: envelope,
    fallbackTitle:
      event.rowIndex === undefined
        ? "The evaluation couldn't be completed"
        : "This row couldn't be run",
  });

  if (event.rowIndex === undefined || !event.targetId) {
    sink.setStatus("error");
    sink.setIsAborting(false);
    sink.setError(detail);
    sink.setResults({ status: "error" });
    showErrorToast({ error: envelope, fallbackTitle: "Couldn't finish the evaluation" });
    return;
  }
  if (event.evaluatorId) {
    writeEvaluatorResult({
      rowIndex: event.rowIndex,
      targetId: event.targetId,
      evaluatorId: event.evaluatorId,
      result: {
        status: "error",
        error_type: "EvaluatorError",
        details: detail,
        traceback: [],
        ...(event.domainError ? { domainError: event.domainError } : {}),
      },
    });
    return;
  }
  // Target error: the code, not the sentence it renders as.
  writeTargetError({
    rowIndex: event.rowIndex,
    targetId: event.targetId,
    errorMsg: event.message,
    domainError: event.domainError,
  });
};

/**
 * Fold one SSE event into the hook and the store. `stopped` and `done` never
 * clear executingCells/runningEvaluators: `resultsAfterRun` removes only this
 * execution's, so concurrent executions keep theirs.
 */
const applyExecutionEvent = (event: EvaluationV3Event, sink: ExecutionSink): void => {
  switch (event.type) {
    case "execution_started":
      sink.setRunId(event.runId);
      // This page owns the run now, so its own write-back bump is not a stranger's.
      useEvaluationsV3Store.getState().rememberRunStartedHere(event.runId);
      sink.setProgress({ completed: 0, total: event.total });
      sink.setResults({ runId: event.runId, status: "running", progress: 0, total: event.total });
      return;
    case "target_result":
      onTargetResult(event, sink);
      return;
    case "evaluator_result":
      writeEvaluatorResult({
        rowIndex: event.rowIndex,
        targetId: event.targetId,
        evaluatorId: event.evaluatorId,
        result: event.result,
      });
      return;
    case "progress":
      sink.setProgress({ completed: event.completed, total: event.total });
      sink.setResults({ progress: event.completed, total: event.total });
      return;
    case "error":
      onErrorEvent(event, sink);
      return;
    case "stopped":
      sink.setStatus("stopped");
      sink.setIsAborting(false);
      sink.setResults({ status: "stopped" });
      return;
    case "done":
      sink.setStatus("completed");
      sink.setIsAborting(false);
      sink.setResults({ status: "success" });
      return;
    default:
      return;
  }
};

/** A run that could not start or stream: its error in registry copy, never the wire message. */
const failExecution = ({ err, sink }: { err: unknown; sink: ExecutionSink }): void => {
  sink.setStatus("error");
  sink.setError(describeError({ error: err, fallbackTitle: "Couldn't run the evaluation" }));
  sink.setIsAborting(false);
};

/** What the page says when it stopped hearing of a run that may still be going on. */
const LOST_RUN_COPY: Record<
  "out_of_reach" | "unconfirmed",
  { title: string; description: string }
> = {
  out_of_reach: {
    title: "Lost the connection to this run",
    description: "The run goes on without this page. Reload the page later to see its results.",
  },
  unconfirmed: {
    title: "Lost the connection while starting the run",
    description:
      "It may have started. Reload the page and check the run history before you run it again.",
  },
};

/** The page no longer hears of the run: said as that, and never as the run's failure. */
const reportLostRun = ({
  reason,
  sink,
}: {
  reason: keyof typeof LOST_RUN_COPY;
  /** Absent once another experiment is open. */
  sink: ExecutionSink | undefined;
}): void => {
  const { title, description } = LOST_RUN_COPY[reason];
  sink?.setStatus("idle");
  sink?.setIsAborting(false);
  toaster.create({ title, description, type: "warning" });
};

/** Whether the server answered the start with a refusal, so no run began. */
const wasRefused = (err: unknown): boolean =>
  // A gateway's 502 or 504 says only that its server's answer was lost.
  err instanceof FetchSSERefusedError && ![502, 504].includes(err.httpStatus);

/** The runs this page follows, and which of them, by start order, filled each cell last. */
const followedRuns = { started: 0, open: 0, lastToFill: new Map<string, number>() };

/** The part of the table an event fills, or undefined for one that fills none. */
const filledBy = (event: EvaluationV3Event): ResultCell | undefined => {
  if (event.type === "target_result") return { rowIndex: event.rowIndex, targetId: event.targetId };
  if (event.type !== "evaluator_result" && event.type !== "error") return undefined;
  const { rowIndex, targetId, evaluatorId } = event;
  if (rowIndex === undefined || !targetId) return undefined;
  return { rowIndex, targetId, ...(evaluatorId ? { evaluatorId } : {}) };
};

/** What the table held, and what was last loaded into it, when a run starts. */
type TableBeforeRun = Pick<EvaluationsV3Store, "results" | "loadedResults">;

const readTable = (): TableBeforeRun => {
  const { results, loadedResults } = useEvaluationsV3Store.getState();
  return { results, loadedResults };
};

/** Whether a reload since the run started brought this cell a newer run's result. */
const wasLoadedSince = ({
  cell,
  before,
}: {
  cell: ResultCell;
  before: TableBeforeRun;
}): boolean => {
  const { loadedResults: loaded } = readTable();
  if (!loaded || loaded === before.loadedResults) return false;
  return wasFilledByLoad({ cell, before: before.results, loaded });
};

/**
 * Folds a run's events, each result once and none over a newer run's. A followed run sends all its
 * results again, seen or not, and by then a newer run may have filled the cell.
 */
const foldingInRunOrder = ({
  sink,
  experimentId,
  before,
}: {
  sink: ExecutionSink;
  experimentId: string | undefined;
  before: TableBeforeRun;
}) => {
  followedRuns.open += 1;
  followedRuns.started += 1;
  const order = followedRuns.started;
  /** Each cell's result heard so far, with what was last loaded by then. */
  const heard = new Map<string, TableBeforeRun["loadedResults"]>();
  /** The sink a result is written with, or undefined for a result the table does not take. */
  const sinkFor = ({ cell, type }: { cell: ResultCell; type: EvaluationV3Event["type"] }) => {
    const id = JSON.stringify([cell.rowIndex, cell.targetId, cell.evaluatorId]);
    const { loadedResults } = readTable();
    const isRepeated = heard.has(id);
    // A reload since may have taken the result off the table, so it is written again.
    if (type !== "error" && isRepeated && heard.get(id) === loadedResults) return undefined;
    heard.set(id, loadedResults);
    const key = `${experimentId}:${id}`;
    if ((followedRuns.lastToFill.get(key) ?? 0) > order || wasLoadedSince({ cell, before })) {
      return undefined;
    }
    followedRuns.lastToFill.set(key, order);
    return isRepeated ? { ...sink, addCost: () => undefined } : sink;
  };
  return {
    fold: (event: EvaluationV3Event): void => {
      const cell = filledBy(event);
      const taking = cell === undefined ? sink : sinkFor({ cell, type: event.type });
      if (taking) applyExecutionEvent(event, taking);
    },
    close: (): void => {
      followedRuns.open -= 1;
      if (followedRuns.open === 0) followedRuns.lastToFill.clear();
    },
  };
};

/** A role that cannot run evaluations is told so instead of sending a run the server refuses. */
const toastRunNotAllowed = (): void => {
  toaster.create({
    title: RUN_NOT_ALLOWED_TITLE,
    description: "Ask an organization admin for access.",
    type: "error",
  });
};

const toastCannotExecute = (): void => {
  toaster.create({
    title: "Cannot execute",
    description: "No project or dataset selected",
    type: "error",
  });
};

/**
 * The results a run starts from: a full run clears everything; a partial run
 * keeps the rest and clears only its own cells (see `resultsBeforePartialRun`).
 */
const startRunResults = ({
  scope,
  executionCells,
  executingCells,
  setResults,
}: {
  scope: ExecutionScope;
  executionCells: CellId[];
  executingCells: Set<string>;
  setResults: EvaluationsV3Store["setResults"];
}): void => {
  if (scope.type === "full") {
    // A full run (not a cell or evaluator rerun) enables the History button.
    useEvaluationsV3Store.setState((state) => ({ ui: { ...state.ui, hasRunThisSession: true } }));
    setResults({
      status: "running",
      executingCells,
      progress: 0,
      total: executionCells.length,
      targetOutputs: {},
      targetMetadata: {},
      evaluatorResults: {},
      errors: {},
    });
    return;
  }
  useEvaluationsV3Store.setState((state) => ({
    results: resultsBeforePartialRun({
      results: state.results,
      evaluatorIds: state.evaluators.map((e) => e.id),
      scope,
      executionCells,
      executingCells,
    }),
  }));
};

/**
 * Ask the server to stop a run. `isAborting` stays true until the `stopped`
 * event arrives; a 404 means the run already finished, which is no failure.
 */
const requestAbort = async ({
  projectId,
  runId,
  setIsAborting,
}: {
  projectId: string;
  runId: string;
  setIsAborting: (isAborting: boolean) => void;
}): Promise<void> => {
  setIsAborting(true);
  try {
    const response = await fetch("/api/experiments/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, runId }),
    });
    if (response.status === 404) {
      setIsAborting(false);
      toaster.create({
        title: "Already finished",
        description: "The run completed on its own before the stop request reached the server.",
        type: "info",
      });
      return;
    }
    if (!response.ok) throw new Error("Failed to abort execution");
  } catch (err) {
    setIsAborting(false);
    showErrorToast({ error: err, fallbackTitle: "Couldn't stop the run" });
  }
};

/** Opens licensing's restriction modal for a refused Lite Member seat, naming the resource. */
type OpenLiteMemberRestriction = (request: { resource?: string; permission?: string }) => void;

/**
 * A run refused because the reader holds a Lite Member seat: licensing's restriction modal
 * offers Request access, so no red toast follows. Answers whether it was that refusal.
 */
const reportLiteMemberRestriction = ({
  err,
  openLiteMemberRestriction,
}: {
  err: unknown;
  openLiteMemberRestriction: OpenLiteMemberRestriction | undefined;
}): boolean => {
  const handled = readHandledError(err);
  if (handled?.code !== "lite_member_restricted" || !openLiteMemberRestriction) return false;
  const { resource, permission } = handled.meta;
  openLiteMemberRestriction({
    ...(typeof resource === "string" ? { resource } : {}),
    ...(typeof permission === "string" ? { permission } : {}),
  });
  return true;
};

/** Follows one stream's own `done` and failures, not the store's shared run status. */
const trackCompletion = () => {
  let hasBegun = false;
  let sawDone = false;
  let runFailed = false;
  let wasStopped = false;
  return {
    see: (event: EvaluationV3Event): void => {
      if (event.type !== "execution_started") hasBegun = true;
      if (event.type === "done") sawDone = true;
      if (event.type === "stopped") wasStopped = true;
      if (event.type === "error" && (event.rowIndex === undefined || !event.targetId)) {
        runFailed = true;
      }
    },
    isCompleted: () => sawDone && !runFailed,
    hasBegun: () => hasBegun,
    hasEnded: () => sawDone || runFailed || wasStopped,
  };
};

/** A refused run said once: licensing's modal for a Lite Member seat, else the error toast. */
const reportRefusal = (refusal: {
  err: unknown;
  openLiteMemberRestriction: OpenLiteMemberRestriction | undefined;
}): void => {
  if (reportLiteMemberRestriction(refusal)) return;
  showErrorToast({ error: refusal.err, fallbackTitle: "Couldn't run the evaluation" });
};

/** Follows a run whose stream closed before its end; one the page never heard named cannot be. */
const followUntilEnd = async ({
  runId,
  hasBegun,
  isOpen,
  ...followed
}: Omit<Parameters<typeof followExperimentRun>[0], "runId"> & {
  runId: string | undefined;
  /** Whether the page heard more of the run than its name. */
  hasBegun: () => boolean;
  /** Whether the editor still holds the run's experiment. */
  isOpen: () => boolean;
}): Promise<"ended" | keyof typeof LOST_RUN_COPY> => {
  if (followed.hasEnded()) return "ended";
  if (runId === undefined) return "unconfirmed";
  const { forgetRunStartedHere, reclaimRunStartedHere } = useEvaluationsV3Store.getState();
  // Until the page heard the run to its end, a save must not go over the board the run writes.
  if (isOpen()) forgetRunStartedHere({ runId });
  const outcome = await followExperimentRun({ ...followed, runId });
  if (outcome === "ended" && isOpen()) reclaimRunStartedHere({ runId });
  if (outcome !== "unknown_run") return outcome;
  return hasBegun() ? "out_of_reach" : "unconfirmed";
};

/** Starts the run and reads its stream until it closes; answers why it failed when it did. */
const readExecution = async ({
  request,
  onEvent,
}: {
  request: NonNullable<ReturnType<typeof buildExecutionRequest>>["request"];
  onEvent: (event: EvaluationV3Event) => void;
}): Promise<unknown> => {
  let failure: unknown;
  try {
    await fetchSSE<EvaluationV3Event>({
      endpoint: "/api/experiments/execute",
      payload: request,
      onEvent,
      shouldStopProcessing: (event) => event.type === "done" || event.type === "stopped",
      timeout: 30_000, // 30s to connect
      chunkTimeout: 300_000, // 5min between events
      onError: (err) => {
        failure = err;
      },
    });
  } catch (err) {
    failure = err;
  }
  return failure;
};

/**
 * Whether the editor still holds the experiment as the run found it. The run goes on at the
 * server after another one is opened; coming back loads the experiment anew, so it stays closed.
 */
const watchOpenExperiment = (experimentId: string | undefined) => {
  let isOpen = useEvaluationsV3Store.getState().experimentId === experimentId;
  const stop = useEvaluationsV3Store.subscribe((state) => {
    if (state.experimentId !== experimentId) isOpen = false;
  });
  return { isOpen: () => isOpen, stop };
};

/**
 * Stream one execution's events into the hook and store, then release only
 * this execution's cells, so concurrent executions keep theirs. A stream that
 * breaks is opened again: only the server says that a run failed.
 */
const streamExecution = async ({
  request,
  executingCells,
  sink,
  onRunStarted,
  openLiteMemberRestriction,
  experimentId,
  before,
}: {
  request: NonNullable<ReturnType<typeof buildExecutionRequest>>["request"];
  executingCells: Set<string>;
  sink: ExecutionSink;
  onRunStarted?: (runId: string) => void;
  openLiteMemberRestriction?: OpenLiteMemberRestriction;
  /** The experiment the run was started on. */
  experimentId: string | undefined;
  before: TableBeforeRun;
}): Promise<{ completed: boolean }> => {
  const view = watchOpenExperiment(experimentId);
  const { isOpen } = view;
  const completion = trackCompletion();
  const { fold, close } = foldingInRunOrder({ sink, experimentId, before });
  let runId: string | undefined;
  const onEvent = (event: EvaluationV3Event): void => {
    if (event.type === "execution_started") {
      // A followed run names itself again.
      if (event.runId === runId) return;
      runId = event.runId;
      // Before the fold, so a caller waiting on the id hears it as soon as it exists.
      onRunStarted?.(event.runId);
    }
    completion.see(event);
    if (isOpen()) fold(event);
  };
  const release = () => {
    close();
    if (!isOpen()) return;
    useEvaluationsV3Store.setState((state) => ({
      results: resultsAfterRun({ results: state.results, executingCells }),
    }));
  };
  const failure = await readExecution({ request, onEvent });
  if (wasRefused(failure)) {
    if (isOpen()) failExecution({ err: failure, sink });
    release();
    view.stop();
    reportRefusal({ err: failure, openLiteMemberRestriction });
    return { completed: false };
  }
  const { projectId } = request;
  const { hasBegun, hasEnded } = completion;
  const outcome = await followUntilEnd({ projectId, runId, onEvent, hasBegun, hasEnded, isOpen });
  if (outcome !== "ended") {
    reportLostRun({ reason: outcome, sink: isOpen() ? sink : undefined });
  }
  release();
  view.stop();
  return { completed: completion.isCompleted() };
};

/** The project a run starts in, or undefined after toasting why it cannot start. */
const startableProjectId = ({
  projectId,
  hasDataset,
}: {
  projectId: string | undefined;
  hasDataset: boolean;
}): string | undefined => {
  if (!projectId || !hasDataset) {
    toastCannotExecute();
    return undefined;
  }
  if (!readWorkbenchAccess().mayRun) {
    toastRunNotAllowed();
    return undefined;
  }
  return projectId;
};

// ============================================================================
// Hook
// ============================================================================

/**
 * Hook for managing evaluation execution.
 * Handles SSE streaming, state updates, and abort functionality.
 */
export const useExecuteEvaluation = (): UseExecuteEvaluationReturn => {
  const { project } = useOrganizationTeamProject();
  const upgradeModal = useLentHooks(UpgradeModalToken);
  const [status, setStatus] = useState<ExecutionStatus>("idle");
  const [runId, setRunId] = useState<string | null>(null);
  const [progress, setProgress] = useState({ completed: 0, total: 0 });
  const [totalCost, setTotalCost] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isAborting, setIsAborting] = useState(false);

  // Get store state and actions
  const {
    experimentId,
    experimentSlug,
    name,
    datasets,
    activeDatasetId,
    targets,
    evaluators,
    concurrency,
    setResults,
    clearResults,
  } = useEvaluationsV3Store(
    useShallow((state) => ({
      experimentId: state.experimentId,
      experimentSlug: state.experimentSlug,
      name: state.name,
      datasets: state.datasets,
      activeDatasetId: state.activeDatasetId,
      targets: state.targets,
      evaluators: state.evaluators,
      concurrency: state.ui.concurrency,
      setResults: state.setResults,
      clearResults: state.clearResults,
    })),
  );

  // Find active dataset
  const activeDataset = datasets.find((d) => d.id === activeDatasetId) ?? datasets[0];

  // Stable across renders, so `execute` keeps its identity like the setters it wraps.
  const sink = useMemo<ExecutionSink>(
    () => ({
      setRunId,
      setProgress,
      addCost: (cost) => setTotalCost((prev) => prev + cost),
      setError,
      setStatus,
      setIsAborting,
      setResults,
    }),
    [setResults],
  );

  // The status, run id and progress belong to the experiment shown: opening another one
  // leaves them idle, while the run itself goes on at the server.
  const shownExperimentId = useRef(experimentId);
  useEffect(() => {
    if (shownExperimentId.current === experimentId) return;
    shownExperimentId.current = experimentId;
    setStatus("idle");
    setRunId(null);
    setProgress({ completed: 0, total: 0 });
    setTotalCost(0);
    setError(null);
    setIsAborting(false);
  }, [experimentId]);

  /**
   * Start execution
   */
  const execute = useCallback(
    async (
      scope: ExecutionScope = { type: "full" },
      options?: {
        onRunStarted?: (runId: string) => void;
        /** The table before the caller marked a cell as running. */
        before?: TableBeforeRun;
      },
    ) => {
      const projectId = startableProjectId({
        projectId: project?.id,
        hasDataset: Boolean(activeDataset),
      });
      if (projectId === undefined) return NOT_RUN;

      // Reset state
      setStatus("running");
      setError(null);
      setTotalCost(0);

      // The request and the cells it covers, comparison dependencies included.
      // Built from state alone (`execution/build-execution-request.ts`) so a run
      // started here and a run started with no page attached cover the same
      // cells and seed the same outputs.
      const built = buildExecutionRequest({
        state: {
          name,
          datasets,
          activeDatasetId,
          targets,
          evaluators,
          experimentId: experimentId ?? undefined,
          experimentSlug: experimentSlug ?? undefined,
          results: useEvaluationsV3Store.getState().results,
        },
        projectId,
        scope,
        concurrency,
      });
      if (!built) {
        toastCannotExecute();
        return NOT_RUN;
      }
      const { request, executionCells } = built;
      const executingCellsSet = createExecutionCellSet(executionCells);

      // Set progress based on actual cells to execute
      setProgress({ completed: 0, total: executionCells.length });

      const before = options?.before ?? readTable();
      startRunResults({ scope, executionCells, executingCells: executingCellsSet, setResults });

      const { completed } = await streamExecution({
        request,
        executingCells: executingCellsSet,
        sink,
        experimentId: experimentId ?? undefined,
        before,
        onRunStarted: options?.onRunStarted,
        openLiteMemberRestriction: upgradeModal
          ? (request) => upgradeModal.openLiteMemberRestriction(request)
          : undefined,
      });
      return { completed, rowIndices: [...new Set(executionCells.map((c) => c.rowIndex))] };
    },
    [
      upgradeModal,
      project?.id,
      activeDataset,
      datasets,
      activeDatasetId,
      experimentId,
      experimentSlug,
      name,
      targets,
      evaluators,
      concurrency,
      sink,
      setResults,
    ],
  );

  /**
   * Request abort
   * Sets isAborting=true which remains true until the `stopped` SSE event is received.
   */
  const abort = useCallback(async () => {
    if (!project?.id || !runId) return;
    await requestAbort({ projectId: project.id, runId, setIsAborting });
  }, [project?.id, runId]);

  /**
   * Reset to idle state
   */
  const reset = useCallback(() => {
    setStatus("idle");
    setRunId(null);
    setProgress({ completed: 0, total: 0 });
    setTotalCost(0);
    setError(null);
    setIsAborting(false);
    clearResults();
  }, [clearResults]);

  /**
   * Re-run a single evaluator for a specific cell.
   * Uses the existing target output to avoid re-running the target.
   * Reuses the existing trace ID to append the evaluator span to the same trace.
   */
  const rerunEvaluator = useCallback(
    async (rowIndex: number, targetId: string, evaluatorId: string) => {
      // Get the existing target output and trace ID from the store
      const state = useEvaluationsV3Store.getState();
      const targetOutput = state.results.targetOutputs[targetId]?.[rowIndex];
      const traceId = state.results.targetMetadata[targetId]?.[rowIndex]?.traceId;

      // A role that cannot run leaves the existing result alone.
      if (!readWorkbenchAccess().mayRun) {
        toastRunNotAllowed();
        return;
      }
      const before = readTable();
      // Immediately set the evaluator result to "running" for UI feedback
      writeEvaluatorResult({ rowIndex, targetId, evaluatorId, result: { status: "running" } });

      // Build the evaluator scope with pre-computed target output
      const scope: ExecutionScope = {
        type: "evaluator",
        rowIndex,
        targetId,
        evaluatorId,
        // Pass target output if available so we don't re-run the target
        targetOutput,
        // Reuse existing trace ID to append evaluator span to the same trace
        traceId,
      };

      await execute(scope, { before });
    },
    [execute],
  );

  /**
   * Run an evaluator on all rows that have existing target outputs.
   * Builds a map of pre-computed outputs and trace IDs, then executes via
   * the evaluator-all-rows scope.
   */
  const runEvaluatorOnAllRows = useCallback(
    async (targetId: string, evaluatorId: string) => {
      const state = useEvaluationsV3Store.getState();
      const { precomputedTargetOutputs, traceIds } = producedRowsOf({
        targetOutputs: state.results.targetOutputs[targetId] ?? [],
        targetMetadata: state.results.targetMetadata[targetId] ?? [],
      });

      // Nothing to run if no rows have outputs
      if (Object.keys(precomputedTargetOutputs).length === 0) return;

      const scope: ExecutionScope = {
        type: "evaluator-all-rows",
        targetId,
        evaluatorId,
        precomputedTargetOutputs,
        traceIds,
      };

      await execute(scope);
    },
    [execute],
  );

  return {
    status,
    runId,
    progress,
    totalCost,
    error,
    isAborting,
    execute,
    rerunEvaluator,
    runEvaluatorOnAllRows,
    abort,
    reset,
  };
};
