/**
 * When a finished batch window counts as settled, and the fact recorded for it: what alerts on
 * batch results read (ADR-263). @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
import { MIN_RETENTION_DAYS } from "@langwatch/data-retention-contract";
import type { EvaluationBatchWindowSettledEventData } from "@langwatch/evaluation-contract";

import type { BatchWindowRecord } from "../repositories/evaluation-batch-window.repository.ts";
import {
  shownBatchStatusOf,
  type BatchItemCounts,
  type BatchWindowRunCounts,
} from "./evaluation-batch.rules.ts";

/** How long after it finished a window waits for its sent items' results before it settles. */
export const BATCH_SETTLE_GRACE_MS = 15 * 60 * 1000;
/** No project keeps its runs for less: until then a window with no run is only late. */
const SHORTEST_RETENTION_MS = MIN_RETENTION_DAYS * 24 * 60 * 60 * 1000;
/** Windows that finished longer ago than this are never reported: older ones predate the fact. */
export const BATCH_REPORT_LOOKBACK_MS = 2 * 60 * 60 * 1000;

const NO_RUNS: BatchWindowRunCounts = {
  judged: 0,
  capped: 0,
  skipped: 0,
  failed: 0,
  passed: 0,
  withVerdict: 0,
  scored: 0,
  scoreSum: 0,
};

/** Every sent item has a result, or the grace since the window finished has passed. */
export function isBatchWindowSettled({
  window,
  counts,
  nowMs,
}: {
  window: Pick<BatchWindowRecord, "status" | "sent" | "finishedAtMs">;
  counts: BatchWindowRunCounts | null;
  nowMs: number;
}): boolean {
  if (window.status === "running" || window.finishedAtMs === null) return false;
  const { judged, capped, skipped, failed } = counts ?? NO_RUNS;
  if (judged + capped + skipped + failed >= window.sent) return true;
  return nowMs - window.finishedAtMs >= BATCH_SETTLE_GRACE_MS;
}

/** The window sent items, yet none of their runs is kept: they passed their retention. */
export function areBatchResultsGone({
  window,
  counts,
  nowMs,
}: {
  window: Pick<BatchWindowRecord, "sent" | "finishedAtMs">;
  counts: BatchItemCounts | null;
  nowMs: number;
}): boolean {
  if (counts !== null || window.sent === 0 || window.finishedAtMs === null) return false;
  return nowMs - window.finishedAtMs >= SHORTEST_RETENTION_MS;
}

/** The settled fact of a finished window, with the counts its runs read. */
export function batchWindowSettledFactOf({
  window,
  counts,
  nowMs,
}: {
  window: BatchWindowRecord;
  counts: BatchWindowRunCounts | null;
  nowMs: number;
}): Omit<EvaluationBatchWindowSettledEventData, "tenantId"> {
  const read = counts ?? NO_RUNS;
  return {
    occurredAt: nowMs,
    projectId: window.projectId,
    monitorId: window.monitorId,
    periodStartMs: window.periodStartMs,
    periodEndMs: window.periodEndMs,
    status: window.status === "running" ? "failed" : shownBatchStatusOf(window.status),
    error: window.error,
    matched: window.matched,
    sent: window.sent,
    judged: read.judged,
    capped: read.capped,
    skipped: read.skipped,
    failed: read.failed,
    passed: read.passed,
    withVerdict: read.withVerdict,
    scored: read.scored,
    averageScore: read.scored > 0 ? read.scoreSum / read.scored : null,
  };
}
