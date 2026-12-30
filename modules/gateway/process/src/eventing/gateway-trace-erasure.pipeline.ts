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
 * gateway_trace_erasure: the gateway's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1).
 * It reacts to trace's marked chunk, erases its voice sessions of those traces and the caller
 * data on their spend, and records `lw.gateway.trace_rows_erased`, which trace folds as progress.
 */
import {
  GATEWAY_TRACE_ERASURE_AGGREGATE_TYPE,
  GATEWAY_TRACE_ERASURE_EVENT_VERSION,
  GATEWAY_TRACE_ERASURE_PIPELINE_NAME,
  GATEWAY_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  GATEWAY_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/gateway-contract";
import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type { GatewayModule } from "../app/gateway.app.ts";
import type { GatewayRepositories } from "../repositories/gateway.repositories.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.gateway.record_trace_rows_erased" as const;
const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.gateway.record_trace_rows_erase_failed" as const;

const recordGatewayTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordGatewayTraceRowsErasedCommandData = z.infer<
  typeof recordGatewayTraceRowsErasedCommandDataSchema
>;

const recordGatewayTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordGatewayTraceRowsEraseFailedCommandData = z.infer<
  typeof recordGatewayTraceRowsEraseFailedCommandDataSchema
>;

const gatewayTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(GATEWAY_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(GATEWAY_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type GatewayTraceRowsErasedEvent = z.infer<typeof gatewayTraceRowsErasedEventSchema>;

const gatewayTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(GATEWAY_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(GATEWAY_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type GatewayTraceRowsEraseFailedEvent = z.infer<typeof gatewayTraceRowsEraseFailedEventSchema>;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordGatewayTraceRowsErasedCommand implements CommandHandler<
  Command<RecordGatewayTraceRowsErasedCommandData>,
  GatewayTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordGatewayTraceRowsErasedCommandDataSchema,
    "Record that gateway erased the voice sessions and spend caller data of a chunk of traces deleted forever",
  );

  handle(command: Command<RecordGatewayTraceRowsErasedCommandData>): GatewayTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<GatewayTraceRowsErasedEvent>({
        aggregateType: GATEWAY_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: GATEWAY_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: GATEWAY_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:gateway:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordGatewayTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/** One failure per marked delivery: a retry's later failure is recorded again. */
class RecordGatewayTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordGatewayTraceRowsEraseFailedCommandData>,
  GatewayTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordGatewayTraceRowsEraseFailedCommandDataSchema,
    "Record that gateway gave up erasing the voice sessions and spend caller data of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordGatewayTraceRowsEraseFailedCommandData>,
  ): GatewayTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<GatewayTraceRowsEraseFailedEvent>({
        aggregateType: GATEWAY_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: GATEWAY_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: GATEWAY_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:gateway:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordGatewayTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** One marked chunk as the peer subscriber delivers it, with the bound's attempt count. */
export type GatewayTraceErasureDelivery = {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
};

export type GatewayTraceErasurePipeline = StaticPipelineDefinition<
  GatewayTraceRowsErasedEvent | GatewayTraceRowsEraseFailedEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordGatewayTraceRowsErasedCommandData }
  | { name: "recordTraceRowsEraseFailed"; payload: RecordGatewayTraceRowsEraseFailedCommandData }
>;

export function buildGatewayTraceErasurePipeline({
  eraseMarkedTraces,
}: {
  eraseMarkedTraces: (delivery: GatewayTraceErasureDelivery) => Promise<void>;
}): GatewayTraceErasurePipeline {
  return definePipeline({
    name: GATEWAY_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: GATEWAY_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([gatewayTraceRowsErasedEventSchema, gatewayTraceRowsEraseFailedEventSchema])
    .withCommand("recordTraceRowsErased", RecordGatewayTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordGatewayTraceRowsEraseFailedCommand)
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

export const gatewayTraceErasureEventing = defineEventingModule({
  pipeline: GATEWAY_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<GatewayRepositories, GatewayModule>) => app.traceErasurePipeline(),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
