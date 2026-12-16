import { nowEpochMs } from "@langwatch/time";

import { ORIGIN_RESOLVED_EVENT_TYPE, SPAN_RECEIVED_EVENT_TYPE } from "../../trace.constants.ts";
import type { TraceSummaryData } from "./trace-projection.ts";

const OLD_TRACE_THRESHOLD_MS = 60 * 60 * 1000;

/**
 * Never re-run an on-message subscriber for a trace whose first span is
 * older than this, even on a genuine new span — bounds the blast radius of
 * any path re-touching historical traces. Distinct from `OLD_TRACE_THRESHOLD_MS`.
 */
export const MAX_TRACE_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Trace-processing events that represent genuine new message content and
 * so should (re-)run on-message subscribers. `origin_resolved` is here too,
 * so deferred-origin traces still dispatch once their origin lands.
 */
const MESSAGE_EVENT_TYPES = new Set<string>([SPAN_RECEIVED_EVENT_TYPE, ORIGIN_RESOLVED_EVENT_TYPE]);

/** True when the trace started before the age cap; with no span start, by its storage anchor. */
export function isTraceOlderThanMaxAge(input: {
  trace: { occurredAt: number; storageAnchorMs?: number | undefined };
  now: number;
}): boolean {
  const { occurredAt, storageAnchorMs } = input.trace;
  const startedAt = occurredAt > 0 ? occurredAt : (storageAnchorMs ?? 0);
  return startedAt > 0 && startedAt < input.now - MAX_TRACE_AGE_MS;
}

/** The trace event a guard judges: when it happened and, when known, when it was written. */
export interface TraceOriginGuardEvent {
  type: string;
  occurredAt: number;
  createdAt?: number;
}

/** The summary with the origin an origin resolution names, when its fold has not caught up yet. */
export function withResolvedOrigin(
  foldState: TraceSummaryData,
  origin: string | undefined,
): TraceSummaryData {
  if (!origin || foldState.attributes?.["langwatch.origin"]) return foldState;
  return { ...foldState, attributes: { ...foldState.attributes, "langwatch.origin": origin } };
}

/** Pure guard check, shared by trace's origin-guarded subscribers and automation's
 *  trace trigger match (ADR-052) so all stay in sync. Returns true when
 *  the subscriber's user-provided body should run. */
export function passesTraceOriginGuards(
  event: TraceOriginGuardEvent,
  foldState: TraceSummaryData,
): boolean {
  const now = nowEpochMs();
  // 1. Skip stale events (a replay redelivers old events). Judged by when the event was written:
  //    a late origin resolution is dated at its trace's start (ADR-087) but written just now.
  if ((event.createdAt ?? event.occurredAt) < now - OLD_TRACE_THRESHOLD_MS) return false;

  // 2. Only genuine message events re-run side-effecting subscribers. A daily
  //    topic-clustering pass re-emits topic_assigned for thousands of
  //    historical traces; without this it would re-run every monitor/alert
  //    over the whole backlog (2026-05-27 read-amp incident).
  if (!MESSAGE_EVENT_TYPES.has(event.type)) return false;

  // 3. Never re-run for a trace whose first span is older than the cutoff,
  //    even on a genuine new span. Checks the TRACE START
  //    (foldState.occurredAt), not event.occurredAt — a re-emitted or late
  //    event is fresh, but the trace itself is days old.
  if (isTraceOlderThanMaxAge({ trace: foldState, now })) {
    return false;
  }

  if (foldState.blockedByGuardrail && !foldState.computedOutput) return false;

  const attrs = foldState.attributes ?? {};
  if (!attrs["langwatch.origin"]) return false;

  return true;
}

/**
 * Whether an id can name a trace: something is left once NUL bytes and whitespace are removed.
 * Ingest still stores blank ids, so each trace-event consumer checks this before it reads the
 * trace or names it in a command. Spec: specs/trace-processing/blank-trace-id-consumers.feature
 */
export function addressesATrace(traceId: string): boolean {
  return traceId.replaceAll("\u0000", "").trim().length > 0;
}

/** The warning a consumer logs, with `traceAddressingOf`'s skip fields, for a blank-id event. */
export const BLANK_TRACE_ID_SKIPPED = "Skipping a trace event whose trace id addresses no trace";

type TraceAddressing =
  | { addresses: true }
  | { addresses: false; skip: { consumer: string; tenantId: string; traceIdLength: number } };

/** Whether a consumer's trace id addresses a trace; `skip` carries the fields to log it under. */
export function traceAddressingOf({
  traceId,
  tenantId,
  consumer,
}: {
  traceId: string;
  tenantId: string;
  consumer: string;
}): TraceAddressing {
  if (addressesATrace(traceId)) return { addresses: true };
  return { addresses: false, skip: { consumer, tenantId, traceIdLength: traceId.length } };
}
