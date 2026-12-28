import {
  DATA_RETENTION_PROJECT_AGGREGATE_TYPE,
  DATA_RETENTION_TRACE_ERASURE_EVENT_VERSION,
  DATA_RETENTION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  DATA_RETENTION_TRACE_ROWS_ERASED_EVENT_TYPE,
  RETENTION_APPLIED_TO_EXISTING_DATA_EVENT_TYPE,
  RETENTION_APPLIED_TO_EXISTING_DATA_EVENT_VERSION,
  retentionAppliedToExistingDataEventDataSchema,
} from "@langwatch/data-retention-contract";
import type { Command, CommandHandler } from "@langwatch/eventing";
import { createTenantId, defineCommandSchema, EventSchema, EventUtils } from "@langwatch/eventing";
import {
  traceRowsEraseFailedEventDataSchema,
  traceRowsErasedEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

const RECORD_RETENTION_APPLIED_TO_EXISTING_DATA_COMMAND_TYPE =
  "lw.data_retention.record_retention_applied_to_existing_data" as const;
const recordRetentionAppliedToExistingDataCommandDataSchema =
  retentionAppliedToExistingDataEventDataSchema;
export type RecordRetentionAppliedToExistingDataCommandData = z.infer<
  typeof recordRetentionAppliedToExistingDataCommandDataSchema
>;

export const retentionAppliedToExistingDataEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(RETENTION_APPLIED_TO_EXISTING_DATA_EVENT_TYPE),
  version: z.literal(RETENTION_APPLIED_TO_EXISTING_DATA_EVENT_VERSION),
  data: retentionAppliedToExistingDataEventDataSchema,
});
export type RetentionAppliedToExistingDataEvent = z.infer<
  typeof retentionAppliedToExistingDataEventSchema
>;

/**
 * Records that a project's existing data was rewritten to a category's retention. Keyed by its
 * instant, days and mode, so a redelivered command records nothing new while two changes in
 * the same millisecond both land.
 */
export class RecordRetentionAppliedToExistingDataCommand implements CommandHandler<
  Command<RecordRetentionAppliedToExistingDataCommandData>,
  RetentionAppliedToExistingDataEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_RETENTION_APPLIED_TO_EXISTING_DATA_COMMAND_TYPE,
    recordRetentionAppliedToExistingDataCommandDataSchema,
    "Record that a retention was applied to a project's existing data",
  );

  handle(
    command: Command<RecordRetentionAppliedToExistingDataCommandData>,
  ): RetentionAppliedToExistingDataEvent[] {
    const data = command.data;
    return [
      EventUtils.createEvent<RetentionAppliedToExistingDataEvent>({
        aggregateType: DATA_RETENTION_PROJECT_AGGREGATE_TYPE,
        aggregateId: data.projectId,
        tenantId: createTenantId(command.tenantId),
        type: RETENTION_APPLIED_TO_EXISTING_DATA_EVENT_TYPE,
        version: RETENTION_APPLIED_TO_EXISTING_DATA_EVENT_VERSION,
        data,
        metadata: {},
        occurredAt: data.occurredAt,
        idempotencyKey: `${data.projectId}:${data.category}:retention_applied:${data.retentionDays}:${data.mode ?? "apply"}:${data.occurredAt}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordRetentionAppliedToExistingDataCommandData): string {
    return payload.projectId;
  }

  static getSpanAttributes(
    payload: RecordRetentionAppliedToExistingDataCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.project.id": payload.projectId,
      "payload.retention.category": payload.category,
      "payload.retention.days": payload.retentionDays,
    };
  }
}

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.data_retention.record_trace_rows_erased" as const;
const recordDataRetentionTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordDataRetentionTraceRowsErasedCommandData = z.infer<
  typeof recordDataRetentionTraceRowsErasedCommandDataSchema
>;

export const dataRetentionTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(DATA_RETENTION_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(DATA_RETENTION_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
export type DataRetentionTraceRowsErasedEvent = z.infer<
  typeof dataRetentionTraceRowsErasedEventSchema
>;

/** One fact per erasure request, project and chunk; a redelivered send appends nothing. */
export class RecordDataRetentionTraceRowsErasedCommand implements CommandHandler<
  Command<RecordDataRetentionTraceRowsErasedCommandData>,
  DataRetentionTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordDataRetentionTraceRowsErasedCommandDataSchema,
    "Record that data-retention erased its pins of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordDataRetentionTraceRowsErasedCommandData>,
  ): DataRetentionTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<DataRetentionTraceRowsErasedEvent>({
        aggregateType: DATA_RETENTION_PROJECT_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: DATA_RETENTION_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: DATA_RETENTION_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:data-retention:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordDataRetentionTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.data_retention.record_trace_rows_erase_failed" as const;
const recordDataRetentionTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordDataRetentionTraceRowsEraseFailedCommandData = z.infer<
  typeof recordDataRetentionTraceRowsEraseFailedCommandDataSchema
>;

export const dataRetentionTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(DATA_RETENTION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(DATA_RETENTION_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
export type DataRetentionTraceRowsEraseFailedEvent = z.infer<
  typeof dataRetentionTraceRowsEraseFailedEventSchema
>;

/** One failure per marked delivery: a retry's later failure is recorded again (ADR-217). */
export class RecordDataRetentionTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordDataRetentionTraceRowsEraseFailedCommandData>,
  DataRetentionTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordDataRetentionTraceRowsEraseFailedCommandDataSchema,
    "Record that data-retention gave up erasing its pins of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordDataRetentionTraceRowsEraseFailedCommandData>,
  ): DataRetentionTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<DataRetentionTraceRowsEraseFailedEvent>({
        aggregateType: DATA_RETENTION_PROJECT_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: DATA_RETENTION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: DATA_RETENTION_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:data-retention:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordDataRetentionTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}
