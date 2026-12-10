import type { Named } from "@langwatch/module";
import { fixed64Schema } from "@langwatch/otlp/trace-request";
import { nowInstant } from "@langwatch/time";
import { z } from "zod";

import {
  ANNOTATION_ADDED_EVENT_TYPE,
  ANNOTATION_REMOVED_EVENT_TYPE,
  ANNOTATIONS_BULK_SYNCED_EVENT_TYPE,
  EVALUATION_OUTCOME_OCCURRED_AT_MAX_MS,
  EVALUATION_OUTCOME_RECORDED_EVENT_TYPE,
  EVALUATION_OUTCOME_TEXT_MAX_LENGTH,
  LOG_CONTRIBUTED_EVENT_TYPE,
  LOG_RECORD_RECEIVED_EVENT_TYPE,
  METRIC_DATA_POINT_CORRELATED_EVENT_TYPE,
  ORIGIN_RESOLVED_EVENT_TYPE,
  SPAN_RECORDED_EVENT_TYPE,
  SPAN_REFERENCED_PAYLOAD_TYPE,
  SPAN_REFERENCED_PAYLOAD_VERSION_LATEST,
  SPAN_REFERENCED_PAYLOAD_VERSIONS,
  TOPIC_ASSIGNED_EVENT_TYPE,
  TRACE_NAME_CHANGED_EVENT_TYPE,
  TRACE_NAME_MAX_LENGTH,
  TRACE_NAME_MIN_LENGTH,
} from "../../trace.constants.ts";
import { logTraceContributionSchema } from "../span/trace-log-contribution.ts";
import {
  isSpanReceivedEvent,
  spanReceivedEventDataSchema,
  spanReceivedEventMetadataSchema,
  spanReceivedEventSchema,
  type SpanReceivedEvent,
  type SpanReceivedEventData,
  type SpanReceivedEventMetadata,
} from "./trace-ingress.events.ts";
import {
  metricCorrelationFields,
  piiRedactionLevelSchema,
  recordTraceSpanEventDataSchema,
} from "./trace-processing.commands.ts";
import { firstUsableAnchor } from "./trace-storage-anchor.ts";

export {
  isSpanReceivedEvent,
  spanReceivedEventDataSchema,
  spanReceivedEventMetadataSchema,
  spanReceivedEventSchema,
};
export type { SpanReceivedEvent, SpanReceivedEventData, SpanReceivedEventMetadata };

const aggregateTypeSchema = z.string().trim().min(1);
/**
 * The contract's own definition of a valid tenant id, so minting a branded
 * value here doesn't require depending on `@langwatch/eventing`'s
 * `createTenantId` for a string brand this contract already declares.
 */
export const tenantIdSchema = z
  .string()
  .trim()
  .min(1, "[SECURITY] TenantId must be a non-empty string for tenant isolation")
  .brand<"TenantId">();
const eventTypeSchema = z.string().trim().min(1);
const eventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();
const traceEventSchema = z.object({
  id: z.string(),
  aggregateId: z.string(),
  aggregateType: aggregateTypeSchema,
  tenantId: tenantIdSchema,
  createdAt: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
  type: eventTypeSchema,
  version: z.string().date(),
  data: z.unknown(),
  metadata: eventMetadataSchema.optional(),
  idempotencyKey: z.string().optional(),
});

/**
 * Base metadata that all events can have. Every event whose metadata fields are all optional
 * takes it `.optional()`: `createEvent` drops an empty object, as main did, so queued and stored
 * events from main carry none, and the queue parses each job against this schema.
 */
const eventMetadataBaseSchema = eventMetadataSchema;

const spanRecordedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(SPAN_RECORDED_EVENT_TYPE),
  data: recordTraceSpanEventDataSchema,
  metadata: eventMetadataBaseSchema.optional(),
});
export interface SpanRecordedEventSchema extends Named<typeof spanRecordedEventSchemaDefinition> {}
export const spanRecordedEventSchema: SpanRecordedEventSchema = spanRecordedEventSchemaDefinition;

type SpanRecordedEvent = z.infer<typeof spanRecordedEventSchema>;

/**
 * Claim-check for `span_received` (ADR-069): staged for subscribers who opt in.
 * Payload, not event; never logged. Fields mirror event envelope.
 */
const spanReferencedPayloadDataSchema = z.object({
  traceId: z.string(),
  spanId: z.string(),
  /** The raw wire span name, mirrored so gates and debugging never need the store. */
  spanName: z.string(),
  /** Span start time (epoch ms) from wire, or null if unparseable. Descriptive only. */
  startTimeUnixMs: z.number().nullable(),
});

const spanReferencedPayloadSchemaDefinition = z.object({
  id: z.string(),
  aggregateId: z.string(),
  aggregateType: aggregateTypeSchema,
  tenantId: tenantIdSchema,
  createdAt: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
  type: z.literal(SPAN_REFERENCED_PAYLOAD_TYPE),
  version: z.enum(SPAN_REFERENCED_PAYLOAD_VERSIONS),
  data: spanReferencedPayloadDataSchema,
  metadata: eventMetadataBaseSchema.optional(),
  idempotencyKey: z.string().optional(),
});
export interface SpanReferencedPayloadSchema extends Named<
  typeof spanReferencedPayloadSchemaDefinition
> {}
export const spanReferencedPayloadSchema: SpanReferencedPayloadSchema =
  spanReferencedPayloadSchemaDefinition;
type SpanReferencedPayload = z.infer<typeof spanReferencedPayloadSchema>;

/**
 * Read staged payload. Returns null if not a span reference; throws on shape/
 * version mismatch (to prevent mixed-deploy mistaken no-op).
 */
export function parseSpanReferencedPayload(value: unknown): SpanReferencedPayload | null {
  const candidate = z.object({ type: z.unknown() }).safeParse(value);
  if (!candidate.success || candidate.data.type !== SPAN_REFERENCED_PAYLOAD_TYPE) {
    return null;
  }
  return spanReferencedPayloadSchema.parse(value);
}

/**
 * Build staged reference for `span_received`. Identity only; descriptive fields
 * let gates/logs skip the store. Total at runtime (no retry on routing seam).
 */
export function makeSpanReferencedPayload(event: SpanReceivedEvent): SpanReferencedPayload {
  const span: Partial<SpanReceivedEvent["data"]["span"]> = event.data.span ?? {};
  const startTimeUnixMs = parseStartTimeUnixMs(span.startTimeUnixNano);
  return {
    id: event.id,
    version: SPAN_REFERENCED_PAYLOAD_VERSION_LATEST,
    aggregateId: event.aggregateId,
    aggregateType: event.aggregateType,
    tenantId: event.tenantId,
    createdAt: event.createdAt,
    occurredAt: event.occurredAt,
    type: SPAN_REFERENCED_PAYLOAD_TYPE,
    data: {
      traceId: String(event.aggregateId),
      spanId: span.spanId ?? "",
      spanName: span.name ?? "",
      startTimeUnixMs,
    },
    metadata: event.metadata,
  };
}

/**
 * Parse ns→ms from wire `startTimeUnixNano`. Delegates to pipeline normalizer.
 * Total return (null on error); precision loss in double is acceptable.
 */
function fixed64ToNanoseconds(normalized: z.infer<typeof fixed64Schema>): number {
  if (typeof normalized === "number") return normalized;
  if (typeof normalized === "string") return Number.parseInt(normalized, 10);

  return Number((BigInt(normalized.high) << 32n) | (BigInt(normalized.low) & 0xffffffffn));
}

function parseStartTimeUnixMs(value: unknown): number | null {
  const parsed = fixed64Schema.safeParse(value);
  if (!parsed.success) {
    return null;
  }

  const nano = fixed64ToNanoseconds(parsed.data);

  if (!Number.isFinite(nano) || nano <= 0) return null;
  return Math.floor(nano / 1e6);
}

/**
 * The business time a trace fold's read window also covers (ADR-087 amendment): a span's own
 * start time, where a backfilled trace's first span filed its row, since a span's occurredAt is
 * its arrival. Every other event, and a span with no usable start, keeps its occurredAt.
 */
export function traceFoldReadAnchorMs(
  event: { type: string; occurredAt: number; data?: unknown },
  now: number = nowInstant().epochMilliseconds,
): number {
  if (!isSpanReceivedEvent(event)) return event.occurredAt;
  const span: Partial<SpanReceivedEvent["data"]["span"]> =
    (event.data as Partial<SpanReceivedEvent["data"]> | undefined)?.span ?? {};
  const startTimeUnixMs = parseStartTimeUnixMs(span.startTimeUnixNano) ?? undefined;
  return firstUsableAnchor({ candidates: [startTimeUnixMs, event.occurredAt], now });
}

/**
 * Zod schema for TopicAssignedEvent metadata.
 */
const topicAssignedEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

/**
 * Zod schema for TopicAssignedEvent data.
 */
const topicAssignedEventDataSchemaDefinition = z.object({
  topicId: z.string().nullable(),
  topicName: z.string().nullable(),
  subtopicId: z.string().nullable(),
  subtopicName: z.string().nullable(),
  isIncremental: z.boolean(),
});
export interface TopicAssignedEventDataSchema extends Named<
  typeof topicAssignedEventDataSchemaDefinition
> {}
export const topicAssignedEventDataSchema: TopicAssignedEventDataSchema =
  topicAssignedEventDataSchemaDefinition;

const topicAssignedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(TOPIC_ASSIGNED_EVENT_TYPE),
  data: topicAssignedEventDataSchema,
  metadata: topicAssignedEventMetadataSchema.optional(),
});
export interface TopicAssignedEventSchema extends Named<
  typeof topicAssignedEventSchemaDefinition
> {}
export const topicAssignedEventSchema: TopicAssignedEventSchema =
  topicAssignedEventSchemaDefinition;
export type TopicAssignedEvent = z.infer<typeof topicAssignedEventSchema>;

/**
 * Type guard for TopicAssignedEvent.
 */
export function isTopicAssignedEvent(event: TraceProcessingEvent): event is TopicAssignedEvent {
  return event.type === TOPIC_ASSIGNED_EVENT_TYPE;
}

/**
 * Zod schema for LogRecordReceivedEvent metadata.
 */
const logRecordReceivedEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

const logRecordReceivedEventDataSchema = z.object({
  traceId: z.string(),
  spanId: z.string(),
  timeUnixMs: z.number(),
  severityNumber: z.number(),
  severityText: z.string(),
  body: z.string(),
  attributes: z.record(z.string(), z.string()),
  resourceAttributes: z.record(z.string(), z.string()),
  scopeName: z.string(),
  scopeVersion: z.string().nullable(),
  piiRedactionLevel: piiRedactionLevelSchema,
});

const logRecordReceivedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(LOG_RECORD_RECEIVED_EVENT_TYPE),
  data: logRecordReceivedEventDataSchema,
  metadata: logRecordReceivedEventMetadataSchema.optional(),
});
export interface LogRecordReceivedEventSchema extends Named<
  typeof logRecordReceivedEventSchemaDefinition
> {}
export const logRecordReceivedEventSchema: LogRecordReceivedEventSchema =
  logRecordReceivedEventSchemaDefinition;

export type LogRecordReceivedEventData = z.infer<typeof logRecordReceivedEventDataSchema>;
export type LogRecordReceivedEvent = z.infer<typeof logRecordReceivedEventSchema>;

const logContributedEventDataSchema = logTraceContributionSchema.omit({
  tenantId: true,
  occurredAt: true,
});

const logContributedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(LOG_CONTRIBUTED_EVENT_TYPE),
  data: logContributedEventDataSchema,
  metadata: eventMetadataBaseSchema.optional(),
});
export interface LogContributedEventSchema extends Named<
  typeof logContributedEventSchemaDefinition
> {}
export const logContributedEventSchema: LogContributedEventSchema =
  logContributedEventSchemaDefinition;
export type LogContributedEvent = z.infer<typeof logContributedEventSchema>;

/**
 * A valid exemplar correlation is deliberately separate from the canonical
 * metric event. Only this trace-scoped event is visible to trace folds.
 */
const metricDataPointCorrelatedEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

const metricDataPointCorrelatedEventDataSchema = z.object(metricCorrelationFields);

const metricDataPointCorrelatedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(METRIC_DATA_POINT_CORRELATED_EVENT_TYPE),
  data: metricDataPointCorrelatedEventDataSchema,
  metadata: metricDataPointCorrelatedEventMetadataSchema.optional(),
});
export interface MetricDataPointCorrelatedEventSchema extends Named<
  typeof metricDataPointCorrelatedEventSchemaDefinition
> {}
export const metricDataPointCorrelatedEventSchema: MetricDataPointCorrelatedEventSchema =
  metricDataPointCorrelatedEventSchemaDefinition;
export type MetricDataPointCorrelatedEvent = z.infer<typeof metricDataPointCorrelatedEventSchema>;

/**
 * Zod schema for OriginResolvedEvent metadata.
 */
const originResolvedEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

/**
 * Zod schema for OriginResolvedEvent data.
 */
const originResolvedEventDataSchemaDefinition = z.object({
  origin: z.string(),
  reason: z.string(),
});
export interface OriginResolvedEventDataSchema extends Named<
  typeof originResolvedEventDataSchemaDefinition
> {}
export const originResolvedEventDataSchema: OriginResolvedEventDataSchema =
  originResolvedEventDataSchemaDefinition;

const originResolvedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(ORIGIN_RESOLVED_EVENT_TYPE),
  data: originResolvedEventDataSchema,
  metadata: originResolvedEventMetadataSchema.optional(),
});
export interface OriginResolvedEventSchema extends Named<
  typeof originResolvedEventSchemaDefinition
> {}
export const originResolvedEventSchema: OriginResolvedEventSchema =
  originResolvedEventSchemaDefinition;
export type OriginResolvedEvent = z.infer<typeof originResolvedEventSchema>;

/**
 * Zod schema for AnnotationAddedEvent metadata.
 */
const annotationAddedEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

/**
 * Zod schema for AnnotationAddedEvent data.
 */
const annotationAddedEventDataSchemaDefinition = z.object({
  traceId: z.string(),
  annotationId: z.string(),
});
export interface AnnotationAddedEventDataSchema extends Named<
  typeof annotationAddedEventDataSchemaDefinition
> {}
export const annotationAddedEventDataSchema: AnnotationAddedEventDataSchema =
  annotationAddedEventDataSchemaDefinition;

const annotationAddedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(ANNOTATION_ADDED_EVENT_TYPE),
  data: annotationAddedEventDataSchema,
  metadata: annotationAddedEventMetadataSchema.optional(),
});
export interface AnnotationAddedEventSchema extends Named<
  typeof annotationAddedEventSchemaDefinition
> {}
export const annotationAddedEventSchema: AnnotationAddedEventSchema =
  annotationAddedEventSchemaDefinition;

export type AnnotationAddedEventData = z.infer<typeof annotationAddedEventDataSchema>;
export type AnnotationAddedEvent = z.infer<typeof annotationAddedEventSchema>;

/**
 * Zod schema for AnnotationRemovedEvent metadata.
 */
const annotationRemovedEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

/**
 * Zod schema for AnnotationRemovedEvent data.
 */
const annotationRemovedEventDataSchemaDefinition = z.object({
  traceId: z.string(),
  annotationId: z.string(),
});
export interface AnnotationRemovedEventDataSchema extends Named<
  typeof annotationRemovedEventDataSchemaDefinition
> {}
export const annotationRemovedEventDataSchema: AnnotationRemovedEventDataSchema =
  annotationRemovedEventDataSchemaDefinition;

const annotationRemovedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(ANNOTATION_REMOVED_EVENT_TYPE),
  data: annotationRemovedEventDataSchema,
  metadata: annotationRemovedEventMetadataSchema.optional(),
});
export interface AnnotationRemovedEventSchema extends Named<
  typeof annotationRemovedEventSchemaDefinition
> {}
export const annotationRemovedEventSchema: AnnotationRemovedEventSchema =
  annotationRemovedEventSchemaDefinition;

export type AnnotationRemovedEventData = z.infer<typeof annotationRemovedEventDataSchema>;
export type AnnotationRemovedEvent = z.infer<typeof annotationRemovedEventSchema>;

/**
 * Zod schema for AnnotationsBulkSyncedEvent metadata.
 */
const annotationsBulkSyncedEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

/**
 * Zod schema for AnnotationsBulkSyncedEvent data.
 */
const annotationsBulkSyncedEventDataSchemaDefinition = z.object({
  traceId: z.string(),
  annotationIds: z.array(z.string()),
});
export interface AnnotationsBulkSyncedEventDataSchema extends Named<
  typeof annotationsBulkSyncedEventDataSchemaDefinition
> {}
export const annotationsBulkSyncedEventDataSchema: AnnotationsBulkSyncedEventDataSchema =
  annotationsBulkSyncedEventDataSchemaDefinition;

const annotationsBulkSyncedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(ANNOTATIONS_BULK_SYNCED_EVENT_TYPE),
  data: annotationsBulkSyncedEventDataSchema,
  metadata: annotationsBulkSyncedEventMetadataSchema.optional(),
});
export interface AnnotationsBulkSyncedEventSchema extends Named<
  typeof annotationsBulkSyncedEventSchemaDefinition
> {}
export const annotationsBulkSyncedEventSchema: AnnotationsBulkSyncedEventSchema =
  annotationsBulkSyncedEventSchemaDefinition;
export type AnnotationsBulkSyncedEvent = z.infer<typeof annotationsBulkSyncedEventSchema>;

/**
 * Zod schema for TraceNameChangedEvent metadata.
 */
const traceNameChangedEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

/**
 * The trim+length bounds mirror ChangeTraceName's input schema, so a replay
 * against bad historical data still rejects via Zod instead of silently
 * overriding with a 4 KB blob.
 */
const traceNameChangedEventDataSchemaDefinition = z.object({
  traceId: z.string(),
  /** New name. Trim happens at the command boundary; the event stores the canonical form. */
  newName: z.string().min(TRACE_NAME_MIN_LENGTH).max(TRACE_NAME_MAX_LENGTH),
  /** User who made the change, if available — for audit + UI attribution. */
  changedByUserId: z.string().nullable(),
});
export interface TraceNameChangedEventDataSchema extends Named<
  typeof traceNameChangedEventDataSchemaDefinition
> {}
export const traceNameChangedEventDataSchema: TraceNameChangedEventDataSchema =
  traceNameChangedEventDataSchemaDefinition;

const traceNameChangedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(TRACE_NAME_CHANGED_EVENT_TYPE),
  data: traceNameChangedEventDataSchema,
  metadata: traceNameChangedEventMetadataSchema.optional(),
});
export interface TraceNameChangedEventSchema extends Named<
  typeof traceNameChangedEventSchemaDefinition
> {}
export const traceNameChangedEventSchema: TraceNameChangedEventSchema =
  traceNameChangedEventSchemaDefinition;

export type TraceNameChangedEventData = z.infer<typeof traceNameChangedEventDataSchema>;
export type TraceNameChangedEvent = z.infer<typeof traceNameChangedEventSchema>;

/**
 * One evaluation's outcome on its trace. `occurredAt` is the trace's own (the fold reads back
 * around it); the evaluation's time and event id ride in the data and order its outcomes.
 */
const evaluationOutcomeRecordedEventDataSchemaDefinition = z.object({
  evaluationId: z.string().min(1),
  evaluatorName: z.string().max(EVALUATION_OUTCOME_TEXT_MAX_LENGTH).nullable(),
  isGuardrail: z.boolean(),
  status: z.enum(["processed", "error", "skipped"]),
  passed: z.boolean().nullable(),
  label: z.string().max(EVALUATION_OUTCOME_TEXT_MAX_LENGTH).nullable(),
  evaluationOccurredAt: z.number().int().nonnegative().max(EVALUATION_OUTCOME_OCCURRED_AT_MAX_MS),
  sourceEventId: z.string().min(1),
  /** The online evaluation's slug, set only on a result it judged outside an audit. */
  onlineEvaluationSlug: z.string().min(1).max(EVALUATION_OUTCOME_TEXT_MAX_LENGTH).nullish(),
});
export interface EvaluationOutcomeRecordedEventDataSchema extends Named<
  typeof evaluationOutcomeRecordedEventDataSchemaDefinition
> {}
export const evaluationOutcomeRecordedEventDataSchema: EvaluationOutcomeRecordedEventDataSchema =
  evaluationOutcomeRecordedEventDataSchemaDefinition;

const evaluationOutcomeRecordedEventSchemaDefinition = z.object({
  ...traceEventSchema.shape,
  type: z.literal(EVALUATION_OUTCOME_RECORDED_EVENT_TYPE),
  data: evaluationOutcomeRecordedEventDataSchema,
  metadata: eventMetadataBaseSchema.optional(),
});
export interface EvaluationOutcomeRecordedEventSchema extends Named<
  typeof evaluationOutcomeRecordedEventSchemaDefinition
> {}
export const evaluationOutcomeRecordedEventSchema: EvaluationOutcomeRecordedEventSchema =
  evaluationOutcomeRecordedEventSchemaDefinition;

export type EvaluationOutcomeRecordedEventData = z.infer<
  typeof evaluationOutcomeRecordedEventDataSchema
>;
export type EvaluationOutcomeRecordedEvent = z.infer<typeof evaluationOutcomeRecordedEventSchema>;

/**
 * Union of all trace processing event types.
 */
export type TraceProcessingEvent =
  | SpanReceivedEvent
  | SpanRecordedEvent
  | TopicAssignedEvent
  | LogRecordReceivedEvent
  | LogContributedEvent
  | MetricDataPointCorrelatedEvent
  | OriginResolvedEvent
  | AnnotationAddedEvent
  | AnnotationRemovedEvent
  | AnnotationsBulkSyncedEvent
  | TraceNameChangedEvent
  | EvaluationOutcomeRecordedEvent;
