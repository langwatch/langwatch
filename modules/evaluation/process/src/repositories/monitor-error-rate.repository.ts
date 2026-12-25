import type { MonitorErrorRateCounts } from "../rules/monitor-error-rate.rules.ts";

/** One revision of one monitor: a change to the monitor starts its counts again. */
export type MonitorRevisionKey = Readonly<{
  projectId: string;
  monitorId: string;
  /** The monitor's `updatedAt`, in epoch milliseconds. */
  monitorRevision: number;
}>;

/** One of a window's error messages, with the cause it was counted with, when it had one. */
export type MonitorTopError = Readonly<{ message: string; cause: string | null }>;

/**
 * The rolling counts of an on-message monitor's settled runs, shared by every worker.
 * Spec: modules/evaluation/specs/monitor-error-rate.feature
 */
export interface MonitorErrorRateRepository {
  /** Counts one settled run at `now` and answers the window's counts, this run included. */
  record(
    input: MonitorRevisionKey & {
      outcome: "processed" | "error";
      /** The normalized message, counted only for an error. */
      errorMessage?: string;
      /** The cause the run stored for that message. */
      errorCause?: string | undefined;
      /** The error is one the project must fix; counted beside the errors. */
      isSetupError?: boolean;
      now: number;
    },
  ): Promise<MonitorErrorRateCounts>;
  /** The window's settled runs at `now`, counting nothing. */
  countRuns(input: MonitorRevisionKey & { now: number }): Promise<number>;
  /** The window's error messages at `now`, the most counted first; empty when none errored. */
  findTopErrors(input: MonitorRevisionKey & { now: number }): Promise<MonitorTopError[]>;
  /** Claims the single report of this revision: true for the first caller only. */
  claimReport(input: MonitorRevisionKey): Promise<boolean>;
  /** Gives the claim back when the report could not be recorded. */
  releaseReport(input: MonitorRevisionKey): Promise<void>;
  /** Whether the monitor sent this stable block (ADR-249) in the `withinMs` before `now`. */
  hasStableBlock(input: {
    projectId: string;
    monitorId: string;
    digest: string;
    now: number;
    withinMs: number;
  }): Promise<boolean>;
  /** Records that a judge call sent this stable block at `now`, for the window after it. */
  recordStableBlock(input: {
    projectId: string;
    monitorId: string;
    digest: string;
    now: number;
  }): Promise<void>;
}
