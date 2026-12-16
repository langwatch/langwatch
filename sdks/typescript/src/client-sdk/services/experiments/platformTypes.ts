/**
 * Types for platform-configured experiments (Experiments Workbench)
 */

import type { ExperimentFeedbackStatus, ExperimentResultFeedback } from "./experiments-api.service";

/**
 * Summary of a completed experiment run
 */
export type ExperimentRunSummary = {
  runId?: string;
  totalCells?: number;
  completedCells?: number;
  failedCells?: number;
  duration?: number;
  runUrl?: string;
  timestamps?: {
    startedAt: number;
    finishedAt?: number;
    stoppedAt?: number;
  };
  targets?: {
    targetId: string;
    name: string;
    passed: number;
    failed: number;
    avgLatency: number;
    totalCost: number;
  }[];
  evaluators?: {
    evaluatorId: string;
    name: string;
    passed: number;
    failed: number;
    /** Cells where the evaluator crashed and gave no verdict; absent on older servers. */
    errored?: number;
    /** 0 when the evaluator gave no verdict at all; check passed + failed before showing it. */
    passRate: number;
    avgScore?: number;
  }[];
  totalPassed?: number;
  totalFailed?: number;
  passRate?: number;
  totalCost?: number;
};

/**
 * Experiment-only run options: the workflow evaluate endpoint has no such field.
 */
export type ExperimentConcurrencyOptions = {
  /**
   * Cells (one row against one target) run at once for this run only, 1 to 24; the
   * experiment's saved setting is untouched. Defaults to the server's. 1 runs them in order.
   */
  concurrency?: number;
};

/**
 * Options for running a platform experiment
 */
export type RunExperimentOptions = {
  /**
   * Polling interval in milliseconds (default: 2000)
   */
  pollInterval?: number;
  /**
   * Maximum time to wait for completion in milliseconds (default: 600000 = 10 minutes)
   */
  timeout?: number;
  /**
   * Callback for progress updates
   */
  onProgress?: (progress: number, total: number) => void;
  /**
   * Version of the experiment's saved dataset to run. Overrides the version the
   * experiment pins; without either, the run saves and reads the current content.
   */
  datasetVersion?: number;
};

/**
 * Inputs that override a platform experiment or workflow run on the server.
 * `data`/`datasetId` are mutually exclusive (backend rejects both).
 * `parameters` overrides target params; `rowIndices` subsets the dataset.
 */
export type RunWithResultsOptions = {
  /**
   * Inline rows to evaluate. Mutually exclusive with `datasetId`.
   */
  data?: Record<string, unknown>[];
  /**
   * Id of a saved dataset to evaluate. Mutually exclusive with `data`.
   */
  datasetId?: string;
  /**
   * Target parameter overrides (e.g. prompt variables, model settings).
   */
  parameters?: Record<string, string | number | boolean>;
  /**
   * Subset of dataset row indices to run.
   */
  rowIndices?: number[];
} & RunExperimentOptions;

/**
 * A single per-row result, mirroring one row of the python SDK's results
 * DataFrame (`_build_df_from_platform`).
 */
export type ExperimentRowResult = {
  /**
   * Index of the dataset row this result belongs to.
   */
  index: number;
  /**
   * Target id, present only for multi-target runs.
   */
  target?: string;
  /**
   * Flattened dataset entry fields for this row.
   */
  input: Record<string, unknown>;
  /**
   * Output produced by the target (`predicted.output`).
   */
  output: unknown;
  /**
   * Trace id of the target execution for this row.
   */
  traceId: string;
  /**
   * Cost of the target execution, when measured.
   */
  cost?: number;
  /**
   * Duration of the target execution in milliseconds, when measured.
   */
  duration?: number;
  /**
   * Error message for this row, when the target execution failed.
   */
  error?: string;
  /**
   * Evaluation results for this row keyed by evaluator name.
   */
  evaluations: Record<string, { score?: number; passed?: boolean }>;
  /**
   * People's thumbs up or down, with their comments, on this row's output.
   */
  feedback: ExperimentResultFeedback[];
};

/**
 * Result of a platform experiment or workflow run, including per-row results
 * and a link to the run in LangWatch.
 */
export type ExperimentRunWithResults = {
  runId: string;
  runUrl: string;
  status: string;
  summary: ExperimentRunSummary;
  rows: ExperimentRowResult[];
  /** Whether each row's `feedback` holds every verdict, only the newest, or none could be read. */
  feedbackStatus: ExperimentFeedbackStatus;
};

/**
 * How `printSummary` decides whether to fail the process.
 */
export type PrintSummaryOptions = {
  /** Call process.exit(1) on failure. Default true. */
  exitOnFailure?: boolean;
  /**
   * Also fail when an evaluator returned a failing verdict or errored instead of judging,
   * or when the server sent no evaluator results. Default false.
   */
  failOnEvaluatorFailures?: boolean;
};

/**
 * Final result of a platform experiment run
 */
export type ExperimentRunResult = {
  runId: string;
  status: "completed" | "failed" | "stopped";
  passed: number;
  failed: number;
  passRate: number;
  duration: number;
  runUrl: string;
  summary: ExperimentRunSummary;
  /**
   * Print a CI-friendly summary of the results. Exits 1 when a cell errored; pass
   * `{ failOnEvaluatorFailures: true }` to also exit 1 when an evaluation failed or an
   * evaluator errored.
   * @param options - `exitOnFailure` (default true), or the options object
   */
  printSummary: (options?: boolean | PrintSummaryOptions) => void;
  /**
   * Human-readable string representation
   */
  toString: () => string;
};
