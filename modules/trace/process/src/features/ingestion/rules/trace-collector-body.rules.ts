// Collector body stages: retrocompatibility rewrites and 4xx refusals.
// Pure functions over already-read bodies, not transport-specific
import { createLogger, validationMeta } from "@langwatch/observability";
import {
  customMetadataSchema,
  langWatchSpanSchema,
  reservedTraceMetadataSchema,
  spanMetricsSchema,
  spanValidatorSchema,
  type CollectorRESTParamsValidator,
  type CustomMetadata,
  type ReservedTraceMetadata,
  type Span,
} from "@langwatch/trace-contract";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ZodError } from "zod";
import { fromZodError } from "zod-validation-error";

import { maybeAddIdsToContextList } from "../../../rules/rag-context-ids.rules.ts";
import {
  TRACE_ID_REFUSED,
  type TraceIdRefusal,
  type TraceIdVerdict,
  traceIdRefusalCounts,
  traceIdRefusalMessage,
  traceIdVerdictOf,
} from "./trace-id-admission.rules.ts";

const logger = createLogger("langwatch.collector");

/**
 * Reports a failure the collector answered but did not raise. Declared beside the stages that
 * call it, rather than on the door, so a stage never has to reach up into its own caller.
 */
export type CollectorErrorReport = (
  error: Error,
  context: Readonly<{ projectId: string; traceId?: string | undefined }>,
) => void;

/** One refused body: the JSON the sender receives, and the status it arrives with. */
export type CollectorRejection = Readonly<{
  rejected: true;
  body: object;
  status: ContentfulStatusCode;
}>;

/** The largest body this door reads before refusing it unread. */
export const COLLECTOR_MAX_BODY_BYTES = 10 * 1024 * 1024;

/** The most spans, and the most evaluations, one trace may carry. */
const COLLECTOR_MAX_PER_TRACE = 200;

/**
 * The thread/user/customer/label keys moved inside `metadata`, and the door still accepts them
 * at the top level. Labels arrive as a string, a list, or an object of key/value pairs.
 */
/** The collector body before its schema parse: a JSON object the legacy rewrites edit in place. */
export type CollectorBody = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function metadataOf(body: CollectorBody): Record<string, unknown> {
  if (isRecord(body.metadata)) return body.metadata;
  // A truthy metadata of another shape is left for the schema to refuse.
  if (body.metadata) return {};
  const metadata: Record<string, unknown> = {};
  for (const key of ["thread_id", "user_id", "customer_id"]) {
    if (key in body) metadata[key] = body[key];
  }
  if ("labels" in body && body.labels) metadata.labels = body.labels;
  body.metadata = metadata;
  return metadata;
}

export function applyLegacyMetadataFields(body: CollectorBody): void {
  const metadata = metadataOf(body);
  const labels = metadata.labels;
  if (!labels) return;
  if (typeof labels === "string") {
    metadata.labels = [labels];
    return;
  }
  if (Array.isArray(labels)) return;
  metadata.labels = isRecord(labels)
    ? Object.entries(labels).map(([key, value]) => `${key}: ${String(value)}`)
    : [];
}

function hasNoVerdict(evaluation: Record<string, unknown>): boolean {
  if (evaluation.status === "error" || evaluation.status === "skipped") return false;

  return (
    (evaluation.passed === undefined || evaluation.passed === null) &&
    (evaluation.score === undefined || evaluation.score === null) &&
    (evaluation.label === undefined || evaluation.label === null)
  );
}

function isNotMilliseconds(timestamp: unknown): boolean {
  return Boolean(timestamp) && String(timestamp).length !== 13;
}

function evaluationTimestampsNotMilliseconds(evaluation: Record<string, unknown>): boolean {
  const timestamps = isRecord(evaluation.timestamps) ? evaluation.timestamps : {};
  return isNotMilliseconds(timestamps.started_at) || isNotMilliseconds(timestamps.finished_at);
}

/**
 * Flags every evaluation that carries an error, and refuses the first one with no verdict or
 * with second-resolution timestamps.
 */
export function findEvaluationRejection(
  body: CollectorBody,
  projectId: string,
): CollectorRejection | null {
  const evaluations = Array.isArray(body.evaluations) ? body.evaluations : [];
  for (const evaluation of evaluations.filter(isRecord)) {
    if (hasNoVerdict(evaluation)) {
      logger.warn(
        { projectId, evaluationId: evaluation.id },
        "evaluation has no passed, score or label",
      );

      return {
        rejected: true,
        body: {
          error: "Either `passed`, `score` or `label` field must be defined for evaluations",
        },
        status: 400,
      };
    }

    if (isRecord(evaluation.error)) {
      evaluation.error.has_error = true;
    }

    if (evaluationTimestampsNotMilliseconds(evaluation)) {
      logger.warn(
        { projectId, evaluationId: evaluation.id },
        "evaluation timestamps not in milliseconds",
      );

      return {
        rejected: true,
        body: {
          error:
            "Evaluation timestamps should be in milliseconds not in seconds, please multiply it by 1000",
        },
        status: 400,
      };
    }
  }

  return null;
}

/** Refuses a `spans` field that is not an array, or one over the per-trace cap. */
export function findSpansShapeRejection(
  body: CollectorBody,
  input: Readonly<{ projectId: string; traceId: string | null | undefined }>,
): CollectorRejection | null {
  const { projectId, traceId } = input;
  if (body.spans && !Array.isArray(body.spans)) {
    // The type, not the value: whatever arrived in place of the array is
    // still the sender's content, and the type is the whole diagnosis.
    logger.warn(
      { projectId, receivedType: typeof body.spans, traceId },
      "invalid spans field, expecting array",
    );

    return {
      rejected: true,
      body: { message: "Invalid 'spans' field, expecting array" },
      status: 400,
    };
  }

  const spansCount = Array.isArray(body.spans) ? body.spans.length : 0;
  if (spansCount > COLLECTOR_MAX_PER_TRACE) {
    logger.info({ projectId, spansCount, traceId }, "[429] Too many spans");

    return {
      rejected: true,
      body: { message: `Too many spans, maximum of ${COLLECTOR_MAX_PER_TRACE} per trace` },
      status: 429,
    };
  }

  return null;
}

/**
 * Mirrors the span cap for evaluations: without it, a 10MB body of minimal evaluation objects
 * yields tens of thousands of sequential event-sourcing dispatches per request (evaluations have
 * no dedup gate, unlike spans).
 */
export function findEvaluationsCapRejection(
  params: CollectorRESTParamsValidator,
  input: Readonly<{ projectId: string; traceId: string | null | undefined }>,
): CollectorRejection | null {
  const count = params.evaluations?.length ?? 0;
  if (count <= COLLECTOR_MAX_PER_TRACE) return null;

  logger.info(
    { projectId: input.projectId, evaluationsCount: count, traceId: input.traceId },
    "[429] Too many evaluations",
  );

  return {
    rejected: true,
    body: { message: `Too many evaluations, maximum of ${COLLECTOR_MAX_PER_TRACE} per trace` },
    status: 429,
  };
}

/** The reserved and the custom halves of a body's metadata, and the origin the body names. */
export type CollectorMetadata = Readonly<{
  reservedTraceMetadata: ReservedTraceMetadata;
  customMetadata: CustomMetadata;
  origin?: string;
}>;

/** What the span fan-out rejected, in the vocabulary `partialSuccess` answers with. */
export type SpanDispatchOutcome = Readonly<{
  rejectedSpans: number;
  dispatchFailures: number;
  rejectionErrors: string[];
}>;

/** What the evaluation fan-out rejected. */
export type EvaluationDispatchOutcome = Readonly<{
  rejectedEvaluations: number;
  evaluationErrors: string[];
}>;

export type CollectorEvaluation = NonNullable<CollectorRESTParamsValidator["evaluations"]>[number];

/** One validated collector body: its spans, the trace they share, and its evaluations. */
export type CollectorIngestInput = Readonly<{
  projectId: string;
  traceId: string;
  spans: Span[];
  metadata: CollectorMetadata;
  expectedOutput: string | null | undefined;
  evaluations: CollectorEvaluation[];
}>;

/** Every span failed to dispatch, or the body was received with what it rejected. */
export type CollectorIngestOutcome =
  | Readonly<{ kind: "failed"; spans: SpanDispatchOutcome }>
  | Readonly<{
      kind: "received";
      spans: SpanDispatchOutcome;
      evaluations: EvaluationDispatchOutcome;
    }>;

/** A body's metadata: the fields LangWatch names, and the sender's own. */
export function splitCollectorMetadata(metadata: Record<string, unknown>): CollectorMetadata {
  const reservedTraceMetadata = Object.fromEntries(
    Object.entries(reservedTraceMetadataSchema.parse(metadata)).filter(
      ([_key, value]) => value !== null && value !== undefined,
    ),
  );
  const remainingMetadata = Object.fromEntries(
    Object.entries(metadata).filter(([key]) => !(key in reservedTraceMetadataSchema.shape)),
  );

  return { reservedTraceMetadata, customMetadata: customMetadataSchema.parse(remainingMetadata) };
}

export function parseCollectorMetadata(
  params: CollectorRESTParamsValidator,
  input: Readonly<{ projectId: string; reportError?: CollectorErrorReport | undefined }>,
): CollectorMetadata | CollectorRejection {
  const origin = params.origin ? { origin: params.origin } : {};
  if (!params.metadata) return { reservedTraceMetadata: {}, customMetadata: {}, ...origin };

  try {
    return { ...splitCollectorMetadata(params.metadata), ...origin };
  } catch (error) {
    const validationError = fromZodError(error as ZodError);
    const validation = validationMeta(error);

    input.reportError?.(new Error("ZodError on parsing metadata"), { projectId: input.projectId });

    // Metadata is customer-authored key/value content, so the values stay
    // out. The rejected KEY names do not: a key refused across many
    // projects is how we learn our reserved-metadata list is too narrow.
    logger.warn({ projectId: input.projectId, ...validation }, "invalid metadata received");

    return { rejected: true, body: { error: validationError.message }, status: 400 };
  }
}

/** Whether a stage refused the body rather than producing its result. */
export function isCollectorRejection<T>(
  result: T | CollectorRejection,
): result is CollectorRejection {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { rejected?: unknown }).rejected === true
  );
}

function applyLegacySpanOutputs(span: Span): void {
  if (typeof span.output !== "undefined") return;
  if (!("outputs" in span)) return;
  const outputs = span.outputs;
  if (!Array.isArray(outputs)) return;

  if (outputs.length === 0) {
    span.output = null;
    return;
  }
  if (outputs.length === 1) {
    span.output = outputs[0];
    return;
  }
  span.output = { type: "list", value: outputs };
}

function normaliseContext<T extends Record<string, unknown>>(context: T): T {
  return {
    ...context,
    ...(typeof context.document_id === "number"
      ? { document_id: `${context.document_id as number}` }
      : {}),
    ...(typeof context.chunk_id === "number" ? { chunk_id: `${context.chunk_id as number}` } : {}),
    content:
      typeof context.content === "string" ? context.content : JSON.stringify(context.content),
  };
}

/**
 * The per-span retrocompatibility rewrites: `id` is still accepted for `span_id`, the trace id
 * falls back to the body's, `outputs` still stands in for `output`, RAG contexts still accept a
 * plain string list and number ids, and every unknown field is dropped.
 */
export function applyLegacySpanFields(
  spans: Span[],
  nullableTraceId: string | null | undefined,
): void {
  spans.forEach((span) => {
    // We changed "id" to "span_id", but we still support "id" for retrocompatibility for a while
    if ("id" in span) {
      span.span_id = span.id as string;
    }
    if (nullableTraceId && !span.trace_id) {
      span.trace_id = nullableTraceId;
    }
    applyLegacySpanOutputs(span);
    if ("contexts" in span) {
      // Keep retrocompatibility of RAG as a simple string list
      span.contexts = maybeAddIdsToContextList(span.contexts);
      span.contexts = span.contexts.map(normaliseContext);
    }
    if (span.error) {
      span.error.has_error = true;
    }

    // Strips, never parses: validation is findSpanRejection's, which answers 400.
    dropUnknownSpanFields(span);
  });
}

function dropUnknownSpanFields(span: Record<string, unknown>): void {
  for (const key of Object.keys(span)) {
    if (!SPAN_FIELDS.has(key)) delete span[key];
  }
}

const SPAN_FIELDS: ReadonlySet<string> = new Set(
  langWatchSpanSchema.options.flatMap((option) => Object.keys(option.shape)),
);

/** The one trace id every span in the body belongs to, or the refusal it earned. */
export function resolveTraceId(
  spans: Span[],
  input: Readonly<{ projectId: string; nullableTraceId: string | null | undefined }>,
): string | CollectorRejection {
  const { projectId, nullableTraceId } = input;
  const traceId = nullableTraceId ?? spans[0]?.trace_id;

  // One id that names no trace refuses the whole request (ADR-251).
  const refusals = collectorTraceIdRefusals({ traceId, spans });
  const [refusal] = refusals;
  if (refusal) {
    logger.warn(
      { entry: "collector", projectId, refused: traceIdRefusalCounts(refusals) },
      TRACE_ID_REFUSED,
    );
    return {
      rejected: true,
      body: { message: traceIdRefusalMessage({ refusal, subject: "Trace ID" }) },
      status: 400,
    };
  }

  if (!traceId) {
    logger.warn(
      {
        projectId,
        traceId: nullableTraceId,
        spanCount: spans.length,
        spanIds: spans.map((span) => span.span_id),
      },
      "trace id not defined",
    );

    return { rejected: true, body: { message: "Trace ID not defined" }, status: 400 };
  }

  const traceIds = Array.from(
    new Set(spans.filter((span) => span.trace_id).map((span) => span.trace_id)),
  );
  if (traceIds[0] && (traceIds.length > 1 || traceIds[0] !== traceId)) {
    logger.warn({ projectId, traceId, traceIds }, "trace ids are not the same");

    return {
      rejected: true,
      body: { message: "All spans must have the same trace id" },
      status: 400,
    };
  }

  return traceId;
}

/** Each span's refusal: its own id's, else the request's; with no span, the request's alone. */
function collectorTraceIdRefusals({
  traceId,
  spans,
}: {
  traceId: unknown;
  spans: readonly Span[];
}): TraceIdRefusal[] {
  const requestVerdict = freeFormTraceIdVerdictOf(traceId);
  const verdicts =
    spans.length === 0
      ? [requestVerdict]
      : spans.map((span) => {
          // A span that inherited the request's id is not judged again: ids can be megabytes.
          if (span.trace_id === traceId) return requestVerdict;
          const own = freeFormTraceIdVerdictOf(span.trace_id);
          return own === "names_a_trace" ? requestVerdict : own;
        });
  return verdicts.filter((verdict): verdict is TraceIdRefusal => verdict !== "names_a_trace");
}

/** Spans are not schema-checked yet: an id that is not a string is left to findSpanRejection. */
function freeFormTraceIdVerdictOf(traceId: unknown): TraceIdVerdict {
  return typeof traceId === "string"
    ? traceIdVerdictOf({ traceId, format: "free_form" })
    : "names_a_trace";
}

function moveExtraneousMetricsToParams(span: Span): void {
  if (!span.metrics) return;
  const validMetrics = spanMetricsSchema.safeParse(span.metrics);
  if (!validMetrics.success) return;

  const extrataneousMetrics = Object.fromEntries(
    Object.entries(span.metrics).filter(([key]) => !(key in validMetrics.data)),
  );
  span.params = { ...span.params, ...extrataneousMetrics };
  span.metrics = validMetrics.data;
}

function spanTimestampsNotMilliseconds(span: Span): boolean {
  return (
    isNotMilliseconds(span.timestamps.started_at) ||
    isNotMilliseconds(span.timestamps.finished_at) ||
    isNotMilliseconds(span.timestamps.first_token_at)
  );
}

function findSpanValidationRejection(
  spans: Span[],
  index: number,
  input: Readonly<{
    projectId: string;
    traceId: string;
    reportError?: CollectorErrorReport | undefined;
  }>,
): CollectorRejection | null {
  const { projectId, traceId } = input;
  try {
    spans[index] = spanValidatorSchema.parse(spans[index]);
  } catch (error) {
    const validation = validationMeta(error);

    input.reportError?.(new Error("ZodError on parsing spans"), { projectId, traceId });

    const validationError = fromZodError(error as ZodError);

    logger.warn({ projectId, index, ...validation }, "invalid span received");

    return {
      rejected: true,
      body: { error: `${validationError.message} at "spans[${index}]"` },
      status: 400,
    };
  }

  return null;
}

/**
 * Validates every span in place, moving its extraneous metrics into params first, and refuses
 * the body at the first span that fails the schema or carries second-resolution timestamps.
 */
export function findSpanRejection(
  spans: Span[],
  input: Readonly<{
    projectId: string;
    traceId: string;
    reportError?: CollectorErrorReport | undefined;
  }>,
): CollectorRejection | null {
  for (const [index, span] of spans.entries()) {
    moveExtraneousMetricsToParams(span);

    const invalid = findSpanValidationRejection(spans, index, input);
    if (invalid) return invalid;

    if (spanTimestampsNotMilliseconds(span)) {
      logger.warn(
        { traceId: input.traceId, projectId: input.projectId },
        "timestamps not in milliseconds for span",
      );

      return {
        rejected: true,
        body: {
          error: "Timestamps should be in milliseconds not in seconds, please multiply it by 1000",
        },
        status: 400,
      };
    }
  }

  return null;
}
