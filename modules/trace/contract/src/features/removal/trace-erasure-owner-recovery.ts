/**
 * What every erasure owner shares when a marked chunk keeps failing (ADR-217 §5): the bound on
 * deliveries, the owners filter a retry marks with, and the reason a failed fact keeps.
 */
import {
  TRACE_ERASURE_FAILURE_REASON_MAX_LENGTH,
  type TraceErasureTracesMarkedEventData,
} from "./trace-removal.events.ts";

/**
 * Deliveries a marked chunk gets before an owner gives up and records it failed: twelve retries,
 * about 27 minutes of the queue's 500ms-doubling backoff capped at 600s, well under the queue's
 * own 25. Precedent: TRACE_EVALUATION_TRIGGER_SUMMARY_ATTEMPTS in evaluation.
 */
export const TRACE_ERASURE_CHUNK_ATTEMPTS = 13;

/** Whether this owner erases the marked chunk: a retry marks it only for the owners that failed. */
export function isMarkedForOwner({
  marked,
  owner,
}: {
  marked: Pick<TraceErasureTracesMarkedEventData, "owners">;
  owner: string;
}): boolean {
  return marked.owners === undefined || marked.owners.includes(owner);
}

/** Whether a failed delivery is retried; the last one records the chunk failed instead. */
export function hasErasureAttemptsLeft({
  deliveryAttempt,
}: {
  /** The queue's 1-based delivery attempt; absent counts as the first. */
  deliveryAttempt?: number | undefined;
}): boolean {
  return (deliveryAttempt ?? 1) < TRACE_ERASURE_CHUNK_ATTEMPTS;
}

/** The error's message, cut to fit the failed fact; it never carries row values. */
export function traceErasureFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const reason = message.trim() || "Erasing failed";
  return reason.slice(0, TRACE_ERASURE_FAILURE_REASON_MAX_LENGTH);
}
