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
  schedule?: MonitorSchedule | null;
  preconditions?: unknown[];
}

/** The last days, or two ISO 8601 instants, 90 days apart at most. */
export type MonitorTestWindow = { days: number } | { from: string; to: string };

export interface PreviewMonitorBody extends MonitorTestSubject {
  /** 1 to 50. Left out, a preview and a test read 5. */
  limit?: number;
  window?: MonitorTestWindow;
}

export interface TestMonitorBody extends PreviewMonitorBody {
  /** The spending limit, in USD. Needed when the evaluator can cost money. */
  limitUsd?: number;
  traceIds?: string[];
  /** Goes with `traceIds`. */
  conversationIds?: string[];
}

export interface TestMonitorOnDatasetBody extends MonitorTestJudge {
  monitorId?: string;
  datasetId: string;
  /** The dataset column each variable reads, by variable name. */
  columns: Record<string, string>;
  expectedColumn?: string;
  limitUsd?: number;
  /** 1 to 50. Left out, 20 rows are judged. */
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

/** What a test spent. */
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

interface MonitorAgreement {
  matched: number;
  compared: number;
}

type MonitorStoredVerdict = Pick<
  MonitorTestVerdict,
  "status" | "passed" | "score" | "label" | "details"
>;

export interface MonitorTestResult extends MonitorTestSpending {
  window: { from: string; to: string };
  traces: (MonitorTestVerdict & {
    traceId: string;
    conversationId?: string;
    /** What the saved evaluation stored for the trace, if anything. Absent without `monitorId`. */
    previous?: MonitorStoredVerdict | null;
    agrees?: boolean | null;
  })[];
  hasMore: boolean;
  /** Absent without `monitorId`, for topics, and when the stored results could not be read. */
  agreement?: MonitorAgreement;
}

export interface MonitorDatasetTest extends MonitorTestSpending {
  rows: (MonitorTestVerdict & {
    rowId: string;
    expected: string | null;
    agrees: boolean | null;
  })[];
  rowCount: number;
  agreement: MonitorAgreement;
}
