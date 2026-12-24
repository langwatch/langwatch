import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import {
  BLANK_TRACE_ID_SKIPPED,
  isSpanReceivedEvent,
  STALE_TRACE_THRESHOLD_MS,
  traceAddressingOf,
  type ResolveOriginCommandData,
  type TraceProcessingEvent,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { z } from "zod";

/**
 * The compact job the deferred check queues: whose trace, and when its first unresolved span
 * happened (the summary lookup's anchor). Never span content (plan origin-compact-job).
 */
export const compactDeferredOriginJobSchema = z.object({
  tenantId: z.string(),
  traceId: z.string(),
  occurredAtMs: z.number(),
});

export type CompactDeferredOriginJob = z.infer<typeof compactDeferredOriginJobSchema>;

/** The compact job for the span that armed the check, read off the delivery's identity. */
export function stageDeferredOriginJob({
  event,
  tenantId,
  traceId,
}: {
  event: Pick<TraceProcessingEvent, "occurredAt">;
  tenantId: string;
  traceId: string;
}): CompactDeferredOriginJob {
  return { tenantId, traceId, occurredAtMs: event.occurredAt };
}

/**
 * A full job is re-guarded by `needsOriginResolution` when it runs, so a span that went stale
 * while queued resolves nothing; a compact job keeps that answer by checking its own instant.
 */
export function isDeferredOriginJobStale(job: CompactDeferredOriginJob): boolean {
  return job.occurredAtMs < nowInstant().epochMilliseconds - STALE_TRACE_THRESHOLD_MS;
}

export type DeferredOriginPayload = {
  id: string;
  tenantId: string;
  traceId: string;
  /** The trace's storage anchor, when its summary was found: the event's time (ADR-087). */
  traceAnchorMs?: number;
};

const logger = createLogger("langwatch:trace-processing:origin-gate");

/** Main's job name, now a fold subscriber (queue key `subscriber:`, main's was `job:`). */
export const DEFERRED_ORIGIN_SUBSCRIBER_NAME = "deferredOriginResolution" as const;

export const DEFERRED_ORIGIN_DELAY_MS = 5 * 60 * 1000;

/** The next release flips this once every worker reads compact bodies (Alex, 2026-10-20). */
export const WRITE_COMPACT_ORIGIN_JOBS = false;

/**
 * Main's dedup, one job per trace: the first unresolved span sets the deadline
 * (extend: false) and later spans neither move it nor replace its payload.
 */
export const DEFERRED_ORIGIN_DEDUP = {
  makeId: (event: TraceProcessingEvent): string => `${event.tenantId}:${event.aggregateId}`,
  ttlMs: DEFERRED_ORIGIN_DELAY_MS + 60_000,
  extend: false,
  replace: false,
};

export function needsOriginResolution({
  event,
  foldState,
}: {
  event: TraceProcessingEvent;
  foldState: TraceSummaryData;
}): boolean {
  // Only a span arrival opens the gate: a clustering pass re-emits
  // topic_assigned stamped with the current time for its whole backlog, so
  // the staleness check below never catches it and months-old traces would
  // have the deferred fallback scheduled (#8191).
  if (!isSpanReceivedEvent(event)) return false;
  if (event.occurredAt < nowInstant().epochMilliseconds - STALE_TRACE_THRESHOLD_MS) return false;
  return !foldState.attributes?.["langwatch.origin"];
}

/** Whether a deferred check's trace id addresses a trace; logs the skip once when it does not. */
export function deferredOriginAddressesATrace({
  tenantId,
  traceId,
}: {
  tenantId: string;
  traceId: string;
}): boolean {
  const addressing = traceAddressingOf({
    traceId,
    tenantId,
    consumer: `trace_processing.${DEFERRED_ORIGIN_SUBSCRIBER_NAME}`,
  });
  if (!addressing.addresses) logger.warn(addressing.skip, BLANK_TRACE_ID_SKIPPED);
  return addressing.addresses;
}

/** Sends resolveOrigin for a trace id `deferredOriginAddressesATrace` has already let through. */
export function createDeferredOriginHandler(
  resolveOrigin: (data: ResolveOriginCommandData) => Promise<void>,
): (payload: DeferredOriginPayload) => Promise<void> {
  return async (payload) => {
    logger.debug(
      { tenantId: payload.tenantId, traceId: payload.traceId },
      "Deferred origin resolution: dispatching resolveOrigin command",
    );
    await resolveOrigin({
      tenantId: payload.tenantId,
      traceId: payload.traceId,
      origin: "application",
      reason: "deferred_fallback",
      // The folds read back within a window around the event's time; stamped now, an event for
      // a backfilled trace misses its row and folds an empty one over it.
      occurredAt:
        payload.traceAnchorMs !== undefined && payload.traceAnchorMs > 0
          ? payload.traceAnchorMs
          : nowInstant().epochMilliseconds,
    });
  };
}
