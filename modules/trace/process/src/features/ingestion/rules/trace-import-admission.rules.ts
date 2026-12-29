/**
 * What the import door takes: each trace is checked on its own and read into what is recorded of
 * it. ADR-289.
 */
import { deriveEvaluatorId } from "@langwatch/evaluation-contract";
import {
  type CollectorEvaluationReceivedEventData,
  collectorEvaluationReceivedEventDataSchema,
  isStorableSpanTimeMs,
} from "@langwatch/trace-contract";
import {
  startedBeforeMonthOf,
  TRACE_IMPORT_MAX_PARTS,
  type TraceImportResult,
  type TraceImportSettings,
  type TraceImportTrace,
  traceImportTraceSchema,
} from "@langwatch/trace-contract/trace-import";
import { fromZodError } from "zod-validation-error";

import { type CollectorMetadata, splitCollectorMetadata } from "./trace-collector-body.rules.ts";
import { traceIdRefusalMessage, traceIdVerdictOf } from "./trace-id-admission.rules.ts";
import type { TraceStarts } from "./trace-import-history.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A trace read and checked, ready to send on. */
export type ReadyTrace = Readonly<{
  trace: TraceImportTrace;
  metadata: CollectorMetadata;
  evaluations: readonly CollectorEvaluationReceivedEventData[];
  /** Whether any of its spans or events is of the current month: the meter counts each. */
  counted: boolean;
  starts: TraceStarts;
}>;
export type Admission = ReadyTrace | TraceImportResult;

/** Checks one trace on its own, so an unreadable one never refuses its neighbours. */
export function admit({
  trace: raw,
  settings,
  now,
}: {
  trace: Record<string, unknown>;
  settings: TraceImportSettings;
  now: number;
}): Admission {
  const rejected = (error: string): TraceImportResult => ({
    trace_id: typeof raw.trace_id === "string" ? raw.trace_id : "",
    status: "rejected",
    counted: false,
    error,
  });
  const parsed = traceImportTraceSchema.safeParse(raw);
  if (!parsed.success) return rejected(fromZodError(parsed.error).message);
  const trace = parsed.data;
  const parts = trace.spans.length + trace.evaluations.length + trace.events.length;
  if (parts > TRACE_IMPORT_MAX_PARTS) {
    return rejected(
      `the trace has ${parts} spans, evaluations and events, at most ${TRACE_IMPORT_MAX_PARTS} are imported`,
    );
  }
  const verdict = traceIdVerdictOf({ traceId: trace.trace_id, format: "free_form" });
  if (verdict !== "names_a_trace") {
    return rejected(traceIdRefusalMessage({ refusal: verdict, subject: "trace_id" }));
  }
  const times = [
    ...trace.spans.flatMap(({ timestamps }) => [timestamps.started_at, timestamps.finished_at]),
    ...trace.events.map(({ timestamp }) => timestamp),
  ];
  if (!times.every(isStorableSpanTimeMs)) {
    return rejected("a span or event time is not a valid timestamp in milliseconds");
  }
  const startedAtMs = Math.min(...trace.spans.map(({ timestamps }) => timestamps.started_at));
  const ageDays = (now - startedAtMs) / DAY_MS;
  if (ageDays > settings.max_past_days) {
    return rejected(`the trace started more than ${settings.max_past_days} days ago`);
  }
  if (settings.retention_days > 0 && ageDays > settings.retention_days) {
    return rejected(
      `the trace is older than the ${settings.retention_days} days this project keeps traces`,
    );
  }
  const read = readMetadata(trace);
  if (!read.storable) return rejected("the metadata holds a value LangWatch cannot store");
  const evaluations = evaluationsOf({ projectId: settings.project_id, trace, startedAtMs });
  const unstorable = evaluations
    .map((evaluation) => collectorEvaluationReceivedEventDataSchema.safeParse(evaluation).error)
    .find((error) => error !== undefined);
  if (unstorable) return rejected(`an evaluation: ${fromZodError(unstorable).message}`);
  const starts = [
    ...trace.spans.map(({ timestamps }) => timestamps.started_at),
    ...trace.events.map(({ timestamp }) => timestamp),
  ];
  const counted = starts.some(
    (at) => !startedBeforeMonthOf({ startedAtMs: at, receivedAtMs: now }),
  );
  return {
    trace,
    metadata: read.metadata,
    evaluations,
    counted,
    starts: { earliestMs: Math.min(...starts), latestMs: Math.max(...starts) },
  };
}

function readMetadata(
  trace: TraceImportTrace,
): { storable: true; metadata: CollectorMetadata } | { storable: false } {
  try {
    return { storable: true, metadata: splitCollectorMetadata(trace.metadata ?? {}) };
  } catch {
    return { storable: false };
  }
}

/** Each evaluation at its own time, under the origin no alert, automation or bill follows. */
function evaluationsOf({
  projectId,
  trace,
  startedAtMs,
}: Readonly<{
  projectId: string;
  trace: TraceImportTrace;
  startedAtMs: number;
}>): CollectorEvaluationReceivedEventData[] {
  const conversationId = trace.metadata?.thread_id;
  return trace.evaluations.map((evaluation) => {
    const status = evaluation.status ?? (evaluation.error ? "error" : "processed");
    const hasVerdict = status === "processed";
    const { finished_at, started_at } = evaluation.timestamps ?? {};
    return {
      tenantId: projectId,
      evaluationId: evaluation.evaluation_id,
      evaluatorId: evaluation.evaluator_id ?? deriveEvaluatorId({ name: evaluation.name }),
      evaluatorType: evaluation.type ?? "custom",
      evaluatorName: evaluation.name,
      traceId: trace.trace_id,
      isGuardrail: evaluation.is_guardrail ?? undefined,
      status,
      score: hasVerdict ? (evaluation.score ?? null) : null,
      passed: hasVerdict ? (evaluation.passed ?? null) : null,
      label: hasVerdict ? (evaluation.label ?? null) : null,
      details: evaluation.details ?? null,
      error: evaluation.error?.message ?? null,
      inputs: evaluation.inputs ?? null,
      origin: "backfill",
      ...(conversationId ? { conversationId } : {}),
      occurredAt: Math.round(finished_at ?? started_at ?? startedAtMs),
    };
  });
}
