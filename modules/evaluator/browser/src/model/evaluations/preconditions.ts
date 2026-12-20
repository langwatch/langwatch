import {
  matchesPreconditions,
  preconditionsReadEvents,
  type PreconditionTraceData,
} from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { findEvaluatorDefinitions } from "@langwatch/evaluator-contract";
import { extractRAGTextualContext } from "@langwatch/trace-contract";
import type {
  CheckPreconditions,
  ElasticSearchTrace,
  ErrorCapture,
  LLMSpan,
  RAGSpan,
  Span,
  Trace,
} from "@langwatch/trace-contract";

export type { PreconditionTraceData } from "@langwatch/analytics-contract";

// ---------------------------------------------------------------------------
// Evaluator required-field checks
// ---------------------------------------------------------------------------

/**
 * Checks evaluator-specific required fields (contexts, expected_output).
 * This is separate from precondition evaluation because it's about evaluator
 * requirements, not user-configured precondition rules.
 */
export function checkEvaluatorRequiredFields({
  evaluatorType,
  spans,
  expectedOutput,
}: {
  evaluatorType: string;
  spans: { type: string; model?: string | null }[];
  expectedOutput?: { value: string } | null;
}): boolean {
  const [evaluator] = findEvaluatorDefinitions(evaluatorType);

  const requiresContexts = evaluator?.requiredFields.includes("contexts");
  if (
    requiresContexts &&
    !spans.some(
      (span) =>
        span.type === "rag" && extractRAGTextualContext((span as RAGSpan).contexts).length > 0,
    )
  ) {
    return false;
  }

  if (evaluator?.requiredFields.includes("expected_output") && !expectedOutput) {
    return false;
  }

  return true;
}

// ---------------------------------------------------------------------------
// Main evaluation function
// ---------------------------------------------------------------------------

/** Every precondition must pass (AND), by the matcher the run on the worker uses too. */
export function evaluatePreconditions({
  traceData,
  preconditions,
}: {
  traceData: PreconditionTraceData;
  preconditions: CheckPreconditions;
}): boolean {
  return matchesPreconditions({ traceData, preconditions });
}

/** Whether a precondition reads event fields, which need an additional trace fetch. */
export function preconditionsNeedEvents(preconditions: CheckPreconditions): boolean {
  return preconditionsReadEvents(preconditions);
}

// ---------------------------------------------------------------------------
// Builder helpers — create PreconditionTraceData from different sources
// ---------------------------------------------------------------------------

/**
 * Build PreconditionTraceData from a legacy collector trace + spans.
 */
export function buildPreconditionTraceDataFromTrace({
  trace,
  spans,
  events,
}: {
  trace: {
    input?: { value: string } | null;
    output?: { value: string } | null;
    metadata?: ElasticSearchTrace["metadata"];
    expected_output?: { value: string } | null;
    origin?: string | null;
    error?: ErrorCapture | null;
    /** A sample trace's own events, read when no `events` are passed. */
    events?: Trace["events"];
  };
  spans: Span[];
  events?: ElasticSearchTrace["events"];
}): PreconditionTraceData {
  const customMetadata: Record<string, string | null> = {};
  if (trace.metadata?.custom) {
    for (const [key, val] of Object.entries(trace.metadata.custom)) {
      customMetadata[key] = metadataValueText(val);
    }
  }

  return {
    input: trace.input?.value ?? null,
    output: trace.output?.value ?? null,
    origin: trace.origin ?? null,
    hasError: Boolean(trace.error),
    userId: trace.metadata?.user_id ?? null,
    threadId: trace.metadata?.thread_id ?? null,
    customerId: trace.metadata?.customer_id ?? null,
    labels: trace.metadata?.labels ?? null,
    promptIds: trace.metadata?.prompt_ids ?? null,
    topicId: trace.metadata?.topic_id ?? null,
    subTopicId: trace.metadata?.subtopic_id ?? null,
    spanTypes: spans.map((span) => span.type),
    spanModels: spans
      .map((span) => (span as LLMSpan).model)
      .filter((model): model is string => typeof model === "string" && model !== ""),
    customMetadata: Object.keys(customMetadata).length > 0 ? customMetadata : null,
    // Not available in legacy collector path — this shape carries parsed
    // metadata only, so a `metadata.value` precondition on a bare OTEL
    // resource attribute cannot resolve here.
    attributes: null,
    annotationIds: [], // Not available in legacy collector path
    events:
      events?.map((e) => ({
        event_type: e.event_type,
        metrics: e.metrics ?? [],
        event_details: e.event_details ?? [],
      })) ??
      trace.events?.map((event) => ({
        event_type: event.event_type,
        metrics: Object.entries(event.metrics).map(([key, value]) => ({ key, value })),
        event_details: Object.entries(event.event_details).map(([key, value]) => ({ key, value })),
      })) ??
      null,
  };
}

/**
 * Build PreconditionTraceData from event-sourcing command data + spans.
 */
export function buildPreconditionTraceDataFromCommand({
  data,
  spans,
  events,
}: {
  data: ExecuteEvaluationCommandData;
  spans: Span[];
  events?: PreconditionTraceData["events"];
}): PreconditionTraceData {
  return {
    input: data.computedInput ?? null,
    output: data.computedOutput ?? null,
    origin: data.origin ?? null,
    hasError: data.hasError ?? false,
    userId: data.userId ?? null,
    threadId: data.threadId ?? null,
    customerId: data.customerId ?? null,
    labels: data.labels ?? null,
    promptIds: data.promptIds ?? null,
    topicId: data.topicId ?? null,
    subTopicId: data.subTopicId ?? null,
    spanTypes: data.spanTypes ?? spans.map((span) => span.type),
    spanModels:
      data.spanModels ??
      spans
        // Only an LLM span carries a model; every other kind contributes
        // nothing here, which the filter below drops.
        .map((span) => ("model" in span ? span.model : undefined))
        .filter((model): model is string => typeof model === "string" && model !== ""),
    customMetadata: data.customMetadata ?? null,
    // Not available at command time — ExecuteEvaluationCommandData carries
    // customMetadata and no raw attributes (see the command schema), so a
    // `metadata.value` precondition on a bare OTEL resource attribute
    // cannot resolve here the way it does for automation triggers.
    attributes: null,
    annotationIds: [], // Not available at command time
    events: events ?? null,
  };
}

function metadataValueText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return value.toString();
  }
  return JSON.stringify(value);
}
