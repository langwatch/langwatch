/**
 * Evaluation's peer reaction to log's record_received (§9): an OpenTelemetry
 * `gen_ai.evaluation.result` log record on a trace is reported as that trace's evaluation.
 * The record itself stays log's, stored as it was.
 */
import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { canonicalLogRecordSchema } from "@langwatch/log-contract";
import { nowInstant } from "@langwatch/time";
import { STALE_TRACE_THRESHOLD_MS } from "@langwatch/trace-contract";
import { z } from "zod";

import {
  OTEL_EVALUATION_RESULT_EVENT_NAME,
  otelEvaluationReports,
} from "../rules/otel-evaluation-result.rules.ts";

export const LOG_EVALUATION_RESULT_DEDUP_TTL_MS = 60_000;

const flatAttributesSchema = z.record(z.string(), z.string());

/** All of the record this subscriber reads. */
export const logEvaluationResultSchema = canonicalLogRecordSchema.pick({
  recordId: true,
  eventName: true,
  wireTraceId: true,
  wireSpanId: true,
  attributesFlatJson: true,
  acceptedAt: true,
  isReportedAgainInRequest: true,
});

type LogEvaluationResult = z.output<typeof logEvaluationResultSchema>;

interface LogEvaluationResultDeps {
  reportEvaluation: (data: ReportEvaluationCommandData) => Promise<void>;
  /** The evaluator id a result gets from its name (the autoslug rule). */
  deriveEvaluatorId: (evaluationName: string) => string;
}

/** The sender's own trace id: a result that names no span is still a result on its trace. */
function namesTrace(record: LogEvaluationResult): boolean {
  return /^[a-f0-9]{32}$/.test(record.wireTraceId) && !/^0+$/.test(record.wireTraceId);
}

/**
 * Pre-enqueue relevance: every other log record, one on no trace, and a result that a later one
 * of its request replaces mint no job.
 */
export function isLogEvaluationResult(record: LogEvaluationResult): boolean {
  if (record.isReportedAgainInRequest) return false;
  return record.eventName === OTEL_EVALUATION_RESULT_EVENT_NAME && namesTrace(record);
}

/**
 * Timed, like an SDK evaluation, by when it was received, so a later request's result always wins.
 * The record id is the same on every delivery, so the evaluation's is too; a stale record from a
 * resync reports nothing.
 */
export function createLogEvaluationResultReport(
  deps: LogEvaluationResultDeps,
): (input: { tenantId: string; record: LogEvaluationResult }) => Promise<void> {
  return async ({ tenantId, record }) => {
    if (record.acceptedAt < nowInstant().epochMilliseconds - STALE_TRACE_THRESHOLD_MS) return;

    const reports = otelEvaluationReports({
      tenantId,
      traceId: record.wireTraceId,
      spanId: record.wireSpanId,
      identity: record.recordId,
      attributes: flatAttributesSchema.parse(JSON.parse(record.attributesFlatJson)),
      occurredAt: record.acceptedAt,
      deriveEvaluatorId: deps.deriveEvaluatorId,
    });
    for (const report of reports) await deps.reportEvaluation(report);
  };
}
