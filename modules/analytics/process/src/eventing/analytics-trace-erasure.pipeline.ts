/**
 * analytics_trace_erasure: Analytics' part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1).
 * It reacts to trace's marked chunk, erases its own evaluation_analytics rows of those traces
 * and records `lw.analytics.trace_rows_erased`, which trace folds as this owner's progress.
 */
import {
  type AnalyticsApi,
  ANALYTICS_TRACE_ERASURE_AGGREGATE_TYPE,
  ANALYTICS_TRACE_ERASURE_EVENT_VERSION,
  ANALYTICS_TRACE_ERASURE_PIPELINE_NAME,
  ANALYTICS_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  ANALYTICS_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/analytics-contract";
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
  type EventingCommands,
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
import { z } from "zod";

import type { AnalyticsRepositories } from "../repositories/analytics.repositories.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.analytics.record_trace_rows_erased" as const;

const recordAnalyticsTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordAnalyticsTraceRowsErasedCommandData = z.infer<
  typeof recordAnalyticsTraceRowsErasedCommandDataSchema
>;

const analyticsTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(ANALYTICS_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(ANALYTICS_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type AnalyticsTraceRowsErasedEvent = z.infer<typeof analyticsTraceRowsErasedEventSchema>;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordAnalyticsTraceRowsErasedCommand implements CommandHandler<
  Command<RecordAnalyticsTraceRowsErasedCommandData>,
  AnalyticsTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordAnalyticsTraceRowsErasedCommandDataSchema,
    "Record that Analytics erased its evaluation analytics rows of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordAnalyticsTraceRowsErasedCommandData>,
  ): AnalyticsTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<AnalyticsTraceRowsErasedEvent>({
        aggregateType: ANALYTICS_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: ANALYTICS_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: ANALYTICS_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:analytics:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordAnalyticsTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.analytics.record_trace_rows_erase_failed" as const;

const recordAnalyticsTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordAnalyticsTraceRowsEraseFailedCommandData = z.infer<
  typeof recordAnalyticsTraceRowsEraseFailedCommandDataSchema
>;

const analyticsTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(ANALYTICS_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(ANALYTICS_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type AnalyticsTraceRowsEraseFailedEvent = z.infer<typeof analyticsTraceRowsEraseFailedEventSchema>;

/** One event per marked event: a chunk marked again by a retry and failing again records again. */
class RecordAnalyticsTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordAnalyticsTraceRowsEraseFailedCommandData>,
  AnalyticsTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordAnalyticsTraceRowsEraseFailedCommandDataSchema,
    "Record that Analytics gave up erasing its evaluation_analytics rows of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordAnalyticsTraceRowsEraseFailedCommandData>,
  ): AnalyticsTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<AnalyticsTraceRowsEraseFailedEvent>({
        aggregateType: ANALYTICS_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: ANALYTICS_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: ANALYTICS_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:analytics:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordAnalyticsTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** One marked chunk as the peer subscriber delivers it, with the bound's attempt count. */
export type AnalyticsTraceErasureDelivery = {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
};

export type AnalyticsTraceErasurePipeline = StaticPipelineDefinition<
  AnalyticsTraceRowsErasedEvent | AnalyticsTraceRowsEraseFailedEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordAnalyticsTraceRowsErasedCommandData }
  | {
      name: "recordTraceRowsEraseFailed";
      payload: RecordAnalyticsTraceRowsEraseFailedCommandData;
    }
>;

export function buildAnalyticsTraceErasurePipeline({
  eraseMarkedTraces,
}: {
  eraseMarkedTraces: (delivery: AnalyticsTraceErasureDelivery) => Promise<void>;
}): AnalyticsTraceErasurePipeline {
  return definePipeline({
    name: ANALYTICS_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: ANALYTICS_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([analyticsTraceRowsErasedEventSchema, analyticsTraceRowsEraseFailedEventSchema])
    .withCommand("recordTraceRowsErased", RecordAnalyticsTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordAnalyticsTraceRowsEraseFailedCommand)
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

/** What the constructed analytics app lends this pipeline; the contract does not carry it. */
type AnalyticsTraceErasureApp = {
  traceErasurePipeline(): AnalyticsTraceErasurePipeline;
  connectTraceErasure(commands: EventingCommands<AnalyticsTraceErasurePipeline>): void;
};

function isTraceErasureApp(app: unknown): app is AnalyticsTraceErasureApp {
  return (
    typeof app === "object" &&
    app !== null &&
    "traceErasurePipeline" in app &&
    "connectTraceErasure" in app
  );
}

function traceErasureAppOf(app: unknown): AnalyticsTraceErasureApp {
  if (!isTraceErasureApp(app)) {
    throw new TypeError("The analytics trace erasure requires the constructed analytics app");
  }
  return app;
}

export const analyticsTraceErasureEventing = defineEventingModule({
  pipeline: ANALYTICS_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<AnalyticsRepositories, AnalyticsApi>) =>
    traceErasureAppOf(app).traceErasurePipeline(),
  connect: ({ app, commands }) => traceErasureAppOf(app).connectTraceErasure(commands),
});
