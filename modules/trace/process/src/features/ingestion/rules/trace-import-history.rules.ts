import { deriveVerdictPassed } from "@langwatch/evaluation-contract";
import type {
  CollectorEvaluationReceivedEventData,
  RecordEvaluationOutcomeCommandData,
} from "@langwatch/trace-contract";

import { isWithinTraceAnchorReach } from "../../../rules/trace-anchor-reach.rules.ts";
import { boundedOutcomeCommand } from "../../../rules/trace-evaluation-analytics.rules.ts";

/** A trace this recent may still be read or written live, so it goes in span by span. */
const LIVE_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

/** When a trace's parts started: its first and its last span or event. */
export type TraceStarts = Readonly<{ earliestMs: number; latestMs: number }>;

/** Whether a trace is old enough to be written with many others, where nothing reacts to it. */
export function isHistory({ starts, nowMs }: { starts: TraceStarts; nowMs: number }): boolean {
  return starts.latestMs < nowMs - LIVE_WINDOW_MS;
}

/**
 * The outcomes a trace's evaluations leave on it, as trace's own subscriber would record them
 * once each was reported: the same bounds, and none too far from the trace to be looked up.
 */
export function historyOutcomes({
  evaluations,
  starts,
  nowMs,
}: {
  evaluations: readonly CollectorEvaluationReceivedEventData[];
  starts: TraceStarts;
  nowMs: number;
}): RecordEvaluationOutcomeCommandData[] {
  const occurredAt = Math.floor(starts.earliestMs);
  return evaluations.flatMap((evaluation) => {
    const { tenantId, traceId, evaluationId } = evaluation;
    if (!traceId) return [];
    if (!isWithinTraceAnchorReach({ occurredAtMs: occurredAt, nearMs: evaluation.occurredAt })) {
      return [];
    }
    const sourceEventId = `import:${evaluationId}`;
    const command: RecordEvaluationOutcomeCommandData = {
      tenantId,
      traceId,
      occurredAt,
      idempotencyKey: `${tenantId}:${traceId}:evaluation-outcome:${sourceEventId}`,
      evaluationId,
      evaluatorName: evaluation.evaluatorName ?? null,
      isGuardrail: evaluation.isGuardrail ?? false,
      status: evaluation.status,
      passed: deriveVerdictPassed(evaluation),
      label: evaluation.label ?? null,
      evaluationOccurredAt: evaluation.occurredAt,
      sourceEventId,
    };
    return [boundedOutcomeCommand({ command, nowMs })];
  });
}
