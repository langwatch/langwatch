import type {
  OnlineEvaluationBackfillStatus,
  OnlineEvaluationBackfillStopReason,
} from "@langwatch/evaluation-contract";

export type BackfillKey = Readonly<{ projectId: string; id: string }>;

/** The last trace read; the next page goes on with older ones. */
export type BackfillCursor = Readonly<{ occurredAt: number; traceId: string }>;

/** What a backfill was asked to do: fixed when it starts. */
export type BackfillPlan = BackfillKey &
  Readonly<{
    monitorId: string;
    evaluatorVersion: number | null;
    monitorRevisionMs: number;
    fromMs: number;
    toMs: number;
    expected: number;
    /** Null only for an evaluation that pays no judge. */
    limitUsd: number | null;
    createdById: string | null;
    createdAtMs: number;
  }>;

export type BackfillCounts = Readonly<{
  checked: number;
  matched: number;
  alreadyJudged: number;
  sent: number;
}>;

export type BackfillRecord = BackfillPlan &
  BackfillCounts &
  Readonly<{
    status: OnlineEvaluationBackfillStatus;
    stopReason: OnlineEvaluationBackfillStopReason | null;
    stopDetail: string | null;
    cursor: BackfillCursor | null;
    readAll: boolean;
    judged: number;
    skipped: number;
    failed: number;
    errorStreak: number;
    spentUsd: number;
    progressedAtMs: number;
    finishedAtMs: number | null;
  }>;

/** How a sent trace ended. */
export type BackfillOutcome = "judged" | "skipped" | "failed";

/**
 * The backfills of online evaluations, one row each: the job's place, counts and spend (ADR-277).
 * Spec: modules/evaluation/specs/online-evaluation-backfill.feature
 */
export interface EvaluationBackfillRepository {
  /** Starts the backfill; false when one of the evaluation is running. */
  create(plan: BackfillPlan): Promise<boolean>;
  /** The backfill, or none. */
  find(input: BackfillKey): Promise<BackfillRecord[]>;
  /** The evaluation's newest backfill, or none. */
  findLatest(input: { projectId: string; monitorId: string }): Promise<BackfillRecord[]>;
  /** The running backfills across projects, oldest first. */
  findRunning(input: { limit: number }): Promise<BackfillKey[]>;
  /** Moves a running backfill past a page and adds what the page held. */
  advance(
    input: BackfillKey & {
      cursor: BackfillCursor;
      readAll: boolean;
      page: BackfillCounts;
      nowMs: number;
    },
  ): Promise<void>;
  /** Adds one sent trace's outcome and cost, and returns the row as it stands then. */
  settle(
    input: BackfillKey & { outcome: BackfillOutcome; costUsd: number; nowMs: number },
  ): Promise<BackfillRecord[]>;
  /** Adds the cost of a judge call that left no result; no trace counts as settled by it. */
  addSpend(input: BackfillKey & { costUsd: number; nowMs: number }): Promise<void>;
  /** Ends a running backfill, or with `stopsDone` a done one too; false when it had ended. */
  end(
    input: BackfillKey & {
      status: Exclude<OnlineEvaluationBackfillStatus, "running">;
      reason: OnlineEvaluationBackfillStopReason | null;
      detail?: string;
      /** For a stop by a trace that was still out when its backfill read as done. */
      stopsDone?: boolean;
      nowMs: number;
    },
  ): Promise<boolean>;
}
