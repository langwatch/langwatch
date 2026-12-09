import {
  type Command,
  type CommandHandler,
  createTenantId,
  defineAggregate,
  defineCommandSchema,
  defineEventingModule,
  definePipeline,
  EventSchema,
  EventUtils,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
/**
 * log_trace_erasure: Log's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1). It reacts to
 * trace's marked chunk, erases its own log records and records `lw.log.trace_rows_erased`, or
 * `lw.log.trace_rows_erase_failed` once its retries ran out; trace folds both.
 */
import {
  LOG_TRACE_ERASURE_AGGREGATE_TYPE,
  LOG_TRACE_ERASURE_EVENT_VERSION,
  LOG_TRACE_ERASURE_PIPELINE_NAME,
  LOG_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  LOG_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/log-contract";
import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type { LogModule } from "../app/log.app.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.log.record_trace_rows_erased" as const;
const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.log.record_trace_rows_erase_failed" as const;

const recordLogTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordLogTraceRowsErasedCommandData = z.infer<
  typeof recordLogTraceRowsErasedCommandDataSchema
>;

const recordLogTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordLogTraceRowsEraseFailedCommandData = z.infer<
  typeof recordLogTraceRowsEraseFailedCommandDataSchema
>;

const logTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(LOG_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(LOG_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type LogTraceRowsErasedEvent = z.infer<typeof logTraceRowsErasedEventSchema>;

const logTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(LOG_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(LOG_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type LogTraceRowsEraseFailedEvent = z.infer<typeof logTraceRowsEraseFailedEventSchema>;

type LogTraceErasureEvent = LogTraceRowsErasedEvent | LogTraceRowsEraseFailedEvent;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordLogTraceRowsErasedCommand implements CommandHandler<
  Command<RecordLogTraceRowsErasedCommandData>,
  LogTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordLogTraceRowsErasedCommandDataSchema,
    "Record that Log erased its log records for a chunk of traces deleted forever",
  );

  handle(command: Command<RecordLogTraceRowsErasedCommandData>): LogTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<LogTraceRowsErasedEvent>({
        aggregateType: LOG_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: LOG_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: LOG_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:log:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordLogTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/** One event per marked delivery that gave up: a retry's second failure is a new fact. */
class RecordLogTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordLogTraceRowsEraseFailedCommandData>,
  LogTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordLogTraceRowsEraseFailedCommandDataSchema,
    "Record that Log gave up erasing its log records for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordLogTraceRowsEraseFailedCommandData>,
  ): LogTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<LogTraceRowsEraseFailedEvent>({
        aggregateType: LOG_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: LOG_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: LOG_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:log:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordLogTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** The marked chunk with the delivery it arrived on. */
export interface LogMarkedTraceErasure {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
}

export type LogTraceErasurePipeline = StaticPipelineDefinition<
  LogTraceErasureEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordLogTraceRowsErasedCommandData }
  | { name: "recordTraceRowsEraseFailed"; payload: RecordLogTraceRowsEraseFailedCommandData }
>;

export function buildLogTraceErasurePipeline({
  eraseMarkedTraces,
}: {
  eraseMarkedTraces: (input: LogMarkedTraceErasure) => Promise<void>;
}): LogTraceErasurePipeline {
  return definePipeline({
    name: LOG_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: LOG_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([logTraceRowsErasedEventSchema, logTraceRowsEraseFailedEventSchema])
    .withCommand("recordTraceRowsErased", RecordLogTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordLogTraceRowsEraseFailedCommand)
    .withPeerSubscriber("eraseTraceRows", {
      eventType: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
      data: traceErasureTracesMarkedEventDataSchema,
      options: { delay: TRACE_ERASURE_OWNER_DELAY_MS },
      handle: (marked, context) =>
        eraseMarkedTraces({
          marked,
          markedEventId: context.eventId,
          deliveryAttempt: context.deliveryAttempt,
        }),
    })
    .build();
}

export const logTraceErasureEventing = defineEventingModule({
  pipeline: LOG_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, LogModule>) => app.traceErasurePipeline(),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
