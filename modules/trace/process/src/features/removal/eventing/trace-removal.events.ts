import { EventSchema } from "@langwatch/eventing";
import {
  TRACE_ARCHIVED_EVENT_TYPE,
  TRACE_ERASURE_COMPLETED_EVENT_TYPE,
  TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE,
  TRACE_ERASURE_FAILED_EVENT_TYPE,
  TRACE_ERASURE_REQUESTED_EVENT_TYPE,
  TRACE_ERASURE_RETRIED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  TRACE_RESTORED_EVENT_TYPE,
  traceArchivedEventDataSchema,
  traceErasureCompletedEventDataSchema,
  traceErasureErasingStartedEventDataSchema,
  traceErasureFailedEventDataSchema,
  traceErasureRequestedEventDataSchema,
  traceErasureRetriedEventDataSchema,
  traceErasureTracesErasedEventDataSchema,
  traceErasureTracesMarkedEventDataSchema,
  traceRestoredEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

/** Archive and restore, one event per chunk of a project's traces (ADR-217). */
export const TRACE_REMOVAL_PIPELINE_NAME = "trace_removal" as const;
export const TRACE_REMOVAL_AGGREGATE_TYPE = "trace_removal" as const;
/** One GDPR erasure request; its tenant is the organization, its id the request's. */
export const TRACE_ERASURE_PIPELINE_NAME = "trace_erasure" as const;
export const TRACE_ERASURE_AGGREGATE_TYPE = "trace_erasure" as const;
export const TRACE_REMOVAL_EVENT_VERSION = "2026-12-02" as const;

export const RECORD_TRACES_ARCHIVED_COMMAND_TYPE = "lw.trace.record_traces_archived" as const;
export const RECORD_TRACES_RESTORED_COMMAND_TYPE = "lw.trace.record_traces_restored" as const;
export const REQUEST_TRACE_ERASURE_COMMAND_TYPE = "lw.trace_erasure.request" as const;
export const MARK_ERASURE_TRACES_COMMAND_TYPE = "lw.trace_erasure.mark_traces" as const;
export const RECORD_ERASING_STARTED_COMMAND_TYPE =
  "lw.trace_erasure.record_erasing_started" as const;
export const RECORD_TRACES_ERASED_COMMAND_TYPE = "lw.trace_erasure.record_traces_erased" as const;
export const COMPLETE_TRACE_ERASURE_COMMAND_TYPE = "lw.trace_erasure.complete" as const;
export const RECORD_ERASURE_FAILED_COMMAND_TYPE = "lw.trace_erasure.record_failed" as const;
export const RETRY_TRACE_ERASURE_COMMAND_TYPE = "lw.trace_erasure.retry" as const;

const tenantShape = { tenantId: z.string().min(1) };

/** A removal command names its batch, which is the event's aggregate. */
export const recordTracesArchivedCommandDataSchema = z.object({
  ...tenantShape,
  removalId: z.string().min(1),
  ...traceArchivedEventDataSchema.shape,
});
export type RecordTracesArchivedCommandData = z.infer<typeof recordTracesArchivedCommandDataSchema>;

export const recordTracesRestoredCommandDataSchema = z.object({
  ...tenantShape,
  removalId: z.string().min(1),
  ...traceRestoredEventDataSchema.shape,
});
export type RecordTracesRestoredCommandData = z.infer<typeof recordTracesRestoredCommandDataSchema>;

export const requestTraceErasureCommandDataSchema = z.object({
  ...tenantShape,
  ...traceErasureRequestedEventDataSchema.shape,
});
export type RequestTraceErasureCommandData = z.infer<typeof requestTraceErasureCommandDataSchema>;

export const markErasureTracesCommandDataSchema = z.object({
  ...tenantShape,
  ...traceErasureTracesMarkedEventDataSchema.shape,
});

/** A failed chunk to mark again, for the owners that failed it only. */
const retriedChunkSchema = traceErasureTracesMarkedEventDataSchema.pick({
  projectId: true,
  traceIds: true,
  chunk: true,
  owners: true,
});
type RetriedChunk = z.infer<typeof retriedChunkSchema>;
export type MarkErasureTracesCommandData = z.infer<typeof markErasureTracesCommandDataSchema>;

export const recordErasingStartedCommandDataSchema = z.object({
  ...tenantShape,
  ...traceErasureErasingStartedEventDataSchema.shape,
});
export type RecordErasingStartedCommandData = z.infer<typeof recordErasingStartedCommandDataSchema>;

export const recordTracesErasedCommandDataSchema = z.object({
  ...tenantShape,
  ...traceErasureTracesErasedEventDataSchema.shape,
});
export type RecordTracesErasedCommandData = z.infer<typeof recordTracesErasedCommandDataSchema>;

export const completeTraceErasureCommandDataSchema = z.object({
  ...tenantShape,
  ...traceErasureCompletedEventDataSchema.shape,
});
export type CompleteTraceErasureCommandData = z.infer<typeof completeTraceErasureCommandDataSchema>;

export const recordErasureFailedCommandDataSchema = z.object({
  ...tenantShape,
  ...traceErasureFailedEventDataSchema.shape,
  /** The marked event that failed; a later marking of the same chunk may fail again. */
  markedEventId: z.string().min(1),
});
export type RecordErasureFailedCommandData = z.infer<typeof recordErasureFailedCommandDataSchema>;

/** The retry fact plus the chunks it marks again, appended together so neither is lost alone. */
export const retryTraceErasureCommandDataSchema = z.object({
  ...tenantShape,
  requestId: z.string().min(1),
  organizationId: z.string().min(1),
  requestedByUserId: z.string().min(1),
  retriedByUserId: z.string().min(1),
  retry: z.number().int().positive(),
  chunks: z.array(retriedChunkSchema).min(1),
});
export type RetryTraceErasureCommandData = z.infer<typeof retryTraceErasureCommandDataSchema>;

const event = <Type extends string, Data extends z.ZodTypeAny>(type: Type, data: Data) =>
  z.object({
    ...EventSchema.shape,
    type: z.literal(type),
    version: z.literal(TRACE_REMOVAL_EVENT_VERSION),
    data,
  });

export const traceArchivedEventSchema = event(
  TRACE_ARCHIVED_EVENT_TYPE,
  traceArchivedEventDataSchema,
);
export const traceRestoredEventSchema = event(
  TRACE_RESTORED_EVENT_TYPE,
  traceRestoredEventDataSchema,
);
export type TraceArchivedEvent = z.infer<typeof traceArchivedEventSchema>;
export type TraceRestoredEvent = z.infer<typeof traceRestoredEventSchema>;
type TraceRemovalEvent = TraceArchivedEvent | TraceRestoredEvent;

export const traceErasureRequestedEventSchema = event(
  TRACE_ERASURE_REQUESTED_EVENT_TYPE,
  traceErasureRequestedEventDataSchema,
);
export const traceErasureTracesMarkedEventSchema = event(
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  traceErasureTracesMarkedEventDataSchema,
);
export const traceErasureErasingStartedEventSchema = event(
  TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE,
  traceErasureErasingStartedEventDataSchema,
);
export const traceErasureTracesErasedEventSchema = event(
  TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
  traceErasureTracesErasedEventDataSchema,
);
export const traceErasureCompletedEventSchema = event(
  TRACE_ERASURE_COMPLETED_EVENT_TYPE,
  traceErasureCompletedEventDataSchema,
);
export const traceErasureFailedEventSchema = event(
  TRACE_ERASURE_FAILED_EVENT_TYPE,
  traceErasureFailedEventDataSchema,
);
export const traceErasureRetriedEventSchema = event(
  TRACE_ERASURE_RETRIED_EVENT_TYPE,
  traceErasureRetriedEventDataSchema,
);
export type TraceErasureRequestedEvent = z.infer<typeof traceErasureRequestedEventSchema>;
export type TraceErasureTracesMarkedEvent = z.infer<typeof traceErasureTracesMarkedEventSchema>;
export type TraceErasureErasingStartedEvent = z.infer<typeof traceErasureErasingStartedEventSchema>;
export type TraceErasureTracesErasedEvent = z.infer<typeof traceErasureTracesErasedEventSchema>;
export type TraceErasureCompletedEvent = z.infer<typeof traceErasureCompletedEventSchema>;
export type TraceErasureFailedEvent = z.infer<typeof traceErasureFailedEventSchema>;
export type TraceErasureRetriedEvent = z.infer<typeof traceErasureRetriedEventSchema>;
export type TraceErasureEvent =
  | TraceErasureRequestedEvent
  | TraceErasureTracesMarkedEvent
  | TraceErasureErasingStartedEvent
  | TraceErasureTracesErasedEvent
  | TraceErasureCompletedEvent
  | TraceErasureFailedEvent
  | TraceErasureRetriedEvent;
