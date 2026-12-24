import {
  EVALUATION_ATTEMPT_FAILED_EVENT_TYPE,
  EVALUATION_COMPLETED_EVENT_TYPE,
  EVALUATION_SPEND_SKIP_REASONS,
  EVALUATION_REPORTED_EVENT_TYPE,
  EVALUATION_SCHEDULED_EVENT_TYPE,
  EVALUATION_STARTED_EVENT_TYPE,
} from "./evaluation-event.constants.ts";
import type {
  EvaluationAttemptFailedEvent,
  EvaluationCompletedEvent,
  EvaluationProcessingEvent,
  EvaluationReportedEvent,
  EvaluationScheduledEvent,
  EvaluationStartedEvent,
} from "./evaluation.events.ts";

/**
 * Type guard for EvaluationScheduledEvent.
 */
export function isEvaluationScheduledEvent(
  event: EvaluationProcessingEvent,
): event is EvaluationScheduledEvent {
  return event.type === EVALUATION_SCHEDULED_EVENT_TYPE;
}

/**
 * Type guard for EvaluationStartedEvent.
 */
export function isEvaluationStartedEvent(
  event: EvaluationProcessingEvent,
): event is EvaluationStartedEvent {
  return event.type === EVALUATION_STARTED_EVENT_TYPE;
}

/**
 * Type guard for EvaluationCompletedEvent.
 */
export function isEvaluationCompletedEvent(
  event: EvaluationProcessingEvent,
): event is EvaluationCompletedEvent {
  return event.type === EVALUATION_COMPLETED_EVENT_TYPE;
}

/**
 * Type guard for EvaluationReportedEvent.
 */
export function isEvaluationReportedEvent(
  event: EvaluationProcessingEvent,
): event is EvaluationReportedEvent {
  return event.type === EVALUATION_REPORTED_EVENT_TYPE;
}

/**
 * Type guard for EvaluationAttemptFailedEvent.
 */
export function isEvaluationAttemptFailedEvent(
  event: EvaluationProcessingEvent,
): event is EvaluationAttemptFailedEvent {
  return event.type === EVALUATION_ATTEMPT_FAILED_EVENT_TYPE;
}

/**
 * A result written for history (origin `backfill`): it is stored and read like any result, due
 * at its trace's time, but nothing reacts to it, so no alert, automation, dependent run, bill or
 * usage signal follows.
 */
export function isBackfillEvaluationReport(event: { type: string; data?: unknown }): boolean {
  return reportedDataHas({ event, key: "origin", value: "backfill" });
}

/**
 * A result of an online evaluation the system created rather than a member (ADR-266): it reaches
 * alerts, automations and dependents like any online result, but is not billed.
 */
export function isSystemCreatedEvaluationReport(event: { type: string; data?: unknown }): boolean {
  return reportedDataHas({ event, key: "systemCreated", value: true });
}

/**
 * A skip written because the monitor's daily cap or a budget over it is spent (ADR-275): nothing
 * was judged, so it is not billed. Read from the reason every such skip has carried.
 */
export function isSpendLimitSkippedEvaluationReport(event: {
  type: string;
  data?: unknown;
}): boolean {
  return (
    reportedDataHas({ event, key: "status", value: "skipped" }) &&
    EVALUATION_SPEND_SKIP_REASONS.some((value) => reportedDataHas({ event, key: "reason", value }))
  );
}

function reportedDataHas({
  event,
  key,
  value,
}: {
  event: { type: string; data?: unknown };
  key: string;
  value: unknown;
}): boolean {
  if (event.type !== EVALUATION_REPORTED_EVENT_TYPE) return false;
  const data = event.data;
  return (
    typeof data === "object" &&
    data !== null &&
    key in data &&
    (data as Record<string, unknown>)[key] === value
  );
}
