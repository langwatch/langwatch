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
import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";
import {
  WEBHOOK_TRACE_ERASURE_AGGREGATE_TYPE,
  WEBHOOK_TRACE_ERASURE_EVENT_VERSION,
  WEBHOOK_TRACE_ERASURE_PIPELINE_NAME,
  WEBHOOK_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  WEBHOOK_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/webhook-contract";
import { z } from "zod";

import type { WebhookModule } from "../app/webhook.app.ts";

/**
 * webhook_trace_erasure: Webhook's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1). It reacts
 * to trace's marked chunk, clears its own deliveries and records `lw.webhook.trace_rows_erased`,
 * or `lw.webhook.trace_rows_erase_failed` once its retries ran out; trace folds both.
 */
const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.webhook.record_trace_rows_erased" as const;
const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.webhook.record_trace_rows_erase_failed" as const;

const recordWebhookTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
type RecordWebhookTraceRowsErasedCommandData = z.infer<
  typeof recordWebhookTraceRowsErasedCommandDataSchema
>;

const recordWebhookTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
type RecordWebhookTraceRowsEraseFailedCommandData = z.infer<
  typeof recordWebhookTraceRowsEraseFailedCommandDataSchema
>;

const webhookTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(WEBHOOK_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(WEBHOOK_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type WebhookTraceRowsErasedEvent = z.infer<typeof webhookTraceRowsErasedEventSchema>;

const webhookTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(WEBHOOK_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(WEBHOOK_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type WebhookTraceRowsEraseFailedEvent = z.infer<typeof webhookTraceRowsEraseFailedEventSchema>;

type WebhookTraceErasureEvent = WebhookTraceRowsErasedEvent | WebhookTraceRowsEraseFailedEvent;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordWebhookTraceRowsErasedCommand implements CommandHandler<
  Command<RecordWebhookTraceRowsErasedCommandData>,
  WebhookTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordWebhookTraceRowsErasedCommandDataSchema,
    "Record that Webhook cleared its deliveries for a chunk of traces deleted forever",
  );

  handle(command: Command<RecordWebhookTraceRowsErasedCommandData>): WebhookTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<WebhookTraceRowsErasedEvent>({
        aggregateType: WEBHOOK_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: WEBHOOK_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: WEBHOOK_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:webhook:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordWebhookTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/** One event per marked delivery that gave up: a retry's second failure is a new fact. */
class RecordWebhookTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordWebhookTraceRowsEraseFailedCommandData>,
  WebhookTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordWebhookTraceRowsEraseFailedCommandDataSchema,
    "Record that Webhook gave up clearing its deliveries for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordWebhookTraceRowsEraseFailedCommandData>,
  ): WebhookTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<WebhookTraceRowsEraseFailedEvent>({
        aggregateType: WEBHOOK_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: WEBHOOK_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: WEBHOOK_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:webhook:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordWebhookTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** The marked chunk with the delivery it arrived on. */
export interface WebhookMarkedTraceErasure {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
}

export type WebhookTraceErasurePipeline = StaticPipelineDefinition<
  WebhookTraceErasureEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordWebhookTraceRowsErasedCommandData }
  | { name: "recordTraceRowsEraseFailed"; payload: RecordWebhookTraceRowsEraseFailedCommandData }
>;

export function buildWebhookTraceErasurePipeline({
  eraseMarkedTraces,
}: {
  eraseMarkedTraces: (input: WebhookMarkedTraceErasure) => Promise<void>;
}): WebhookTraceErasurePipeline {
  return definePipeline({
    name: WEBHOOK_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: WEBHOOK_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([webhookTraceRowsErasedEventSchema, webhookTraceRowsEraseFailedEventSchema])
    .withCommand("recordTraceRowsErased", RecordWebhookTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordWebhookTraceRowsEraseFailedCommand)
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

export const webhookTraceErasureEventing = defineEventingModule({
  pipeline: WEBHOOK_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, WebhookModule>) => app.traceErasurePipeline(),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
