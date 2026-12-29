import type { MonitorSchedule } from "./monitors-api.service";

/** The evaluator a test runs: a saved one, at a label or version, or one described in the body. */
export interface MonitorTestJudge {
  evaluatorId?: string;
  evaluatorLabel?: string;
  evaluatorVersion?: number;
  evaluator?: { evaluatorType: string; settings?: Record<string, unknown> };
}

/** What a test runs on: a saved online evaluation, changes to it, or a query of its own. */
export interface MonitorTestSubject extends MonitorTestJudge {
  monitorId?: string;
  query?: string;
  level?: string;
  schedule?: MonitorSchedule;
  preconditions?: unknown[];
}

/** The last days, or two ISO 8601 instants, 90 days apart at most. */
export type MonitorTestWindow = { days: number } | { from: string; to: string };

export interface PreviewMonitorBody extends MonitorTestSubject {
  /** 1 to 50. Left out, a preview and a test read 5 and a backtest 20. */
  limit?: number;
  window?: MonitorTestWindow;
}

export interface TestMonitorBody extends PreviewMonitorBody {
  /** The most the request may spend, in USD. Needed when the evaluator can cost money. */
  limitUsd?: number;
  traceIds?: string[];
  conversationIds?: string[];
}

export interface BacktestMonitorOnDatasetBody extends MonitorTestJudge {
  monitorId?: string;
  datasetId: string;
  /** The dataset column each variable reads, by variable name. */
  columns: Record<string, string>;
  expectedColumn?: string;
  limitUsd?: number;
  limit?: number;
}

/** One verdict of a test; a test is never stored as an evaluation result. */
export interface MonitorTestVerdict {
  variables: Record<string, unknown>;
  status: "processed" | "skipped" | "error";
  passed: boolean | null;
  score: number | null;
  label: string | null;
  details: string | null;
  /** Null when no cost was read: unknown when `limitUsd` is set, nothing when it is null. */
  costUsd: number | null;
}

/** What a test or backtest spent. */
export interface MonitorTestSpending {
  limitUsd: number | null;
  /** Null when no call's cost could be read. */
  totalCostUsd: number | null;
  judgeCalls: number;
  /** Calls whose cost could not be read; they are not in `totalCostUsd`. */
  unknownCostCalls: number;
  stoppedAtLimit: boolean;
  /** A call was still running when the request ended; its cost is recorded later. */
  hasLateCosts: boolean;
  contentHidden?: true;
}

export interface MonitorPreview {
  window: { from: string; to: string };
  /** The project's retention in days, when it cut the window short. */
  cutToDays: number | null;
  traces: { traceId: string; conversationId?: string; variables: Record<string, unknown> }[];
  hasMore: boolean;
  checkedMatches?: number;
  contentHidden?: true;
}

export interface MonitorTestResult extends MonitorTestSpending {
  window: { from: string; to: string };
  traces: (MonitorTestVerdict & { traceId: string; conversationId?: string })[];
  hasMore: boolean;
}

interface MonitorAgreement {
  matched: number;
  compared: number;
}

export interface MonitorBacktest extends MonitorTestSpending {
  window: { from: string; to: string };
  rows: (MonitorTestVerdict & {
    traceId: string;
    conversationId?: string;
    /** The verdict the saved evaluation stored for the trace, if any. */
    previous: Pick<MonitorTestVerdict, "status" | "passed" | "score" | "label"> | null;
    agrees: boolean | null;
  })[];
  hasMore: boolean;
  agreement: MonitorAgreement;
}

export interface MonitorDatasetBacktest extends MonitorTestSpending {
  rows: (MonitorTestVerdict & {
    rowId: string;
    expected: string | null;
    agrees: boolean | null;
  })[];
  rowCount: number;
  agreement: MonitorAgreement;
}
