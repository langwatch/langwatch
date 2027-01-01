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
 * The longest a trace may take to arrive and still be judged by online evaluations, and how far
 * before an arrival their micro-batch reads. Spec: online-evaluation-late-traces.feature
 */
export const LATE_TRACE_LIMIT_MS = 3 * 24 * 60 * 60 * 1000;

/** The longest a trace event may wait in our queues and still start an online evaluation. */
export const EVALUATION_QUEUE_ALLOWANCE_MS = 24 * 60 * 60 * 1000;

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
  return isTraceOlderThan({ trace: input.trace, at: input.now, ageMs: MAX_TRACE_AGE_MS });
}

/**
 * True when a trace is too old for a result settled now to fire an alert: past the limit online
 * evaluations wait for a late trace, plus the time its evaluation may spend in our queues.
 */
export function isTraceTooOldForEvaluationAlert(input: {
  trace: { occurredAt: number; storageAnchorMs?: number | undefined };
  now: number;
}): boolean {
  const ageMs = LATE_TRACE_LIMIT_MS + EVALUATION_QUEUE_ALLOWANCE_MS;
  return isTraceOlderThan({ trace: input.trace, at: input.now, ageMs });
}

function isTraceOlderThan({
  trace: { occurredAt, storageAnchorMs },
  at,
  ageMs,
}: {
  trace: { occurredAt: number; storageAnchorMs?: number | undefined };
  at: number;
  ageMs: number;
}): boolean {
  const startedAt = occurredAt > 0 ? occurredAt : (storageAnchorMs ?? 0);
  return startedAt > 0 && startedAt < at - ageMs;
}

/** The trace event a guard judges: when it happened and, when known, when it was written. */
export interface TraceOriginGuardEvent {
  type: string;
  occurredAt: number;
  createdAt?: number;
}

/** A span the platform made about a trace, such as an agent judge's step: no bill follows it. */
export function isUnbilledSpan(event: { type: string; data?: unknown }): boolean {
  if (event.type !== SPAN_RECEIVED_EVENT_TYPE) return false;
  const { data } = event;
  return typeof data === "object" && data !== null && "unbilled" in data && data.unbilled === true;
}

/** The summary with the origin an origin resolution names, when its fold has not caught up yet. */
export function withResolvedOrigin(
  foldState: TraceSummaryData,
  origin: string | undefined,
): TraceSummaryData {
  if (!origin || foldState.attributes?.["langwatch.origin"]) return foldState;
  return { ...foldState, attributes: { ...foldState.attributes, "langwatch.origin": origin } };
}

/** Pure guard check for automation's trace trigger match (ADR-052). Returns true when the
 *  trace's triggers should be matched. */
export function passesTraceOriginGuards(
  event: TraceOriginGuardEvent,
  foldState: TraceSummaryData,
): boolean {
  const now = nowEpochMs();
  if (!isFreshMessageEvent({ event, now, freshnessMs: OLD_TRACE_THRESHOLD_MS })) return false;

  // Never re-run for a trace whose first span is older than the cutoff,
  // even on a genuine new span. Checks the TRACE START
  // (foldState.occurredAt), not event.occurredAt — a re-emitted or late
  // event is fresh, but the trace itself is days old.
  if (isTraceOlderThanMaxAge({ trace: foldState, now })) {
    return false;
  }

  return hasJudgeableContent(foldState);
}

/**
 * The online evaluation trigger's guard: a message event written within the queue allowance, on
 * a trace that arrived within {@link LATE_TRACE_LIMIT_MS} of its start.
 */
export function passesEvaluationTriggerGuards({
  event,
  foldState,
  now,
}: {
  event: TraceOriginGuardEvent;
  foldState: TraceSummaryData;
  now: number;
}): boolean {
  if (!isFreshMessageEvent({ event, now, freshnessMs: EVALUATION_QUEUE_ALLOWANCE_MS })) {
    return false;
  }
  const arrivedAt = arrivedAtOf({ event, foldState });
  if (isTraceOlderThan({ trace: foldState, at: arrivedAt, ageMs: LATE_TRACE_LIMIT_MS })) {
    return false;
  }
  return hasJudgeableContent(foldState);
}

/**
 * A span event is dated when it arrived. An origin resolution is dated at its trace's start
 * (ADR-087) and written minutes later, so its trace is dated by its first span. A summary without
 * one gives the earlier of its first write and its latest event, neither before the trace arrived.
 */
function arrivedAtOf({
  event,
  foldState,
}: {
  event: TraceOriginGuardEvent;
  foldState: TraceSummaryData;
}): number {
  const writtenAt = event.createdAt ?? event.occurredAt;
  if (event.type !== ORIGIN_RESOLVED_EVENT_TYPE) return Math.min(event.occurredAt, writtenAt);
  if (foldState.firstSpanArrivedAt !== undefined) {
    return Math.min(writtenAt, foldState.firstSpanArrivedAt);
  }
  const known = [foldState.createdAt, foldState.LastEventOccurredAt].filter((at) => at > 0);
  return Math.min(writtenAt, ...known);
}

function isFreshMessageEvent({
  event,
  now,
  freshnessMs,
}: {
  event: TraceOriginGuardEvent;
  now: number;
  freshnessMs: number;
}): boolean {
  // Skip old events delivered again. Judged by when the event was written: a late origin
  // resolution is dated at its trace's start (ADR-087) but written just now.
  if ((event.createdAt ?? event.occurredAt) < now - freshnessMs) return false;

  // Only genuine message events re-run side-effecting subscribers. A daily topic-clustering
  // pass re-emits topic_assigned for thousands of historical traces; without this it would
  // re-run every monitor/alert over the whole backlog (2026-05-27 read-amp incident).
  return MESSAGE_EVENT_TYPES.has(event.type);
}

/** Whether the trace has a resolved origin, and an output when a guardrail blocked it. */
function hasJudgeableContent(foldState: TraceSummaryData): boolean {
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
