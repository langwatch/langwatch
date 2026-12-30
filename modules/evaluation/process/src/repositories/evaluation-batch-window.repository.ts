import type { BatchWindowStatus } from "../rules/evaluation-batch.rules.ts";

/** One evaluation's window, by the end that identifies it. */
export type BatchWindowKey = Readonly<{
  projectId: string;
  monitorId: string;
  periodEndMs: number;
}>;

/** A window as stored: what it matched and sent, and how it ended. */
export type BatchWindowRecord = BatchWindowKey &
  Readonly<{
    periodStartMs: number;
    status: BatchWindowStatus;
    matched: number;
    sent: number;
    error: string | null;
    startedAtMs: number;
    finishedAtMs: number | null;
    /** Up to when its late traces were judged; null when an older release recorded it. */
    lateReadAtMs: number | null;
    /** Where a read of its late traces stopped part way; null when none is open. */
    lateCursor: BatchLateCursor | null;
    /** Whether its items are conversations; null, so traces, when an older release recorded it. */
    byConversation: boolean | null;
  }>;

/** What one window counts, by its end: conversations, or traces when false or null. */
export type BatchWindowUnit = Pick<
  BatchWindowRecord,
  "monitorId" | "periodEndMs" | "byConversation"
>;

/** The last trace an unfinished read of late traces reached, and when the read began. */
export type BatchLateCursor = Readonly<{ afterTraceId: string; sinceMs: number }>;

/** A window to record as running; its items are traces unless it says conversations. */
export type BatchWindowClaim = BatchWindowKey &
  Readonly<{ periodStartMs: number; nowMs: number; byConversation?: boolean }>;

/** The most windows one read of an evaluation's windows after a time returns. */
export const BATCH_WINDOWS_ENDING_LIMIT = 1_000;

/** The end of an evaluation's latest window, and its earliest window by start. */
export type BatchLatestEnd = Readonly<{
  monitorId: string;
  periodEndMs: number;
  earliest: Pick<BatchWindowRecord, "periodStartMs" | "periodEndMs" | "status" | "error">;
}>;

/**
 * The windows of batch-level online evaluations, one row per evaluation and window end (ADR-261).
 * Spec: modules/evaluation/specs/online-evaluation-batch-level.feature
 */
export interface EvaluationBatchWindowRepository {
  /** The latest window end of each listed evaluation that has one, across projects. */
  findLatestEnds(input: { monitorIds: readonly string[] }): Promise<BatchLatestEnd[]>;
  /** Records the window as running unless a row holds its end; true when this call claimed it. */
  claim(input: BatchWindowClaim): Promise<boolean>;
  /** Records how the claimed window ended. */
  finish(
    input: BatchWindowKey & {
      status: Exclude<BatchWindowStatus, "running">;
      matched: number;
      sent: number;
      error: string | null;
      nowMs: number;
    },
  ): Promise<void>;
  /**
   * Claims again a crashed window, as the clock owes it (ADR-266); true when this call claimed
   * it. A release before the `crashed` status stored a crash as failed with `crashError`.
   */
  reclaimCrashed(input: BatchWindowClaim & { crashError: string }): Promise<boolean>;
  /** Drops a claimed window that did not start reading, so the next tick runs it again. */
  release(input: BatchWindowKey): Promise<void>;
  /** Marks the listed evaluations' windows running since before `beforeMs` as crashed. */
  failStale(input: {
    monitorIds: readonly string[];
    beforeMs: number;
    error: string;
    nowMs: number;
  }): Promise<void>;
  /**
   * The listed evaluations' windows that finished at or after `finishedSinceMs` and whose settled
   * fact is not recorded yet, across projects (ADR-263).
   */
  findUnreported(input: {
    monitorIds: readonly string[];
    finishedSinceMs: number;
  }): Promise<BatchWindowRecord[]>;
  /** Marks the window's settled fact as recorded, so the clock leaves it. */
  markReported(input: BatchWindowKey & { nowMs: number }): Promise<void>;
  /** The evaluation's windows that end after `afterMs`, oldest first, at most the first 1,000. */
  findEndingAfter(input: {
    projectId: string;
    monitorId: string;
    afterMs: number;
  }): Promise<BatchWindowRecord[]>;
  /** Records up to when the listed windows' late traces were judged, and ends an open read. */
  markLateRead(input: {
    projectId: string;
    monitorId: string;
    periodEndsMs: readonly number[];
    readAtMs: number;
  }): Promise<void>;
  /** Records where a read of the window's late traces stopped part way, for the next run. */
  saveLateCursor(input: BatchWindowKey & { cursor: BatchLateCursor }): Promise<void>;
  /**
   * Adds late items to what the window matched and sent; one already added counts once, and
   * `uncounted` ones, which the window counts already, are only kept. Returns how many were
   * counted. Sets the unit of an older release's window.
   */
  addLateItems(
    input: BatchWindowKey & {
      items: readonly string[];
      uncounted?: readonly string[];
      byConversation: boolean;
    },
  ): Promise<number>;
  /** The late items added to the window. */
  findLateItems(input: BatchWindowKey): Promise<string[]>;
  /** The ends of the evaluation's windows after `afterMs` that late items were added to. */
  findEndsWithLateItems(input: {
    projectId: string;
    monitorId: string;
    afterMs: number;
  }): Promise<number[]>;
  /**
   * What each window of the listed evaluations that ends after `afterMs` and by `untilMs` counts,
   * each evaluation's oldest first.
   */
  findUnits(input: {
    projectId: string;
    monitorIds: readonly string[];
    afterMs: number;
    untilMs: number;
  }): Promise<BatchWindowUnit[]>;
  /** The evaluation's windows, newest first. */
  findRecent(input: {
    projectId: string;
    monitorId: string;
    limit: number;
  }): Promise<BatchWindowRecord[]>;
}
