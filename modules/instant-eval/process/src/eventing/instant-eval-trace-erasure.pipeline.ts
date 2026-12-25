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
 * instant_eval_trace_erasure: Instant Eval's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1).
 * It reacts to trace's marked chunk, erases its own judgments of those traces and records
 * `lw.instant_eval.trace_rows_erased`, which trace folds as this owner's progress.
 */
import {
  INSTANT_EVAL_TRACE_ERASURE_AGGREGATE_TYPE,
  INSTANT_EVAL_TRACE_ERASURE_EVENT_VERSION,
  INSTANT_EVAL_TRACE_ERASURE_PIPELINE_NAME,
  INSTANT_EVAL_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  INSTANT_EVAL_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/instant-eval-contract";
import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type { InstantEvalModule } from "../app/instant-eval.app.ts";
import type { InstantEvalRepositories } from "../repositories/instant-eval.repositories.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.instant_eval.record_trace_rows_erased" as const;

const recordInstantEvalTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordInstantEvalTraceRowsErasedCommandData = z.infer<
  typeof recordInstantEvalTraceRowsErasedCommandDataSchema
>;

const instantEvalTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(INSTANT_EVAL_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(INSTANT_EVAL_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type InstantEvalTraceRowsErasedEvent = z.infer<typeof instantEvalTraceRowsErasedEventSchema>;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordInstantEvalTraceRowsErasedCommand implements CommandHandler<
  Command<RecordInstantEvalTraceRowsErasedCommandData>,
  InstantEvalTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordInstantEvalTraceRowsErasedCommandDataSchema,
    "Record that Instant Eval erased its judgments of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordInstantEvalTraceRowsErasedCommandData>,
  ): InstantEvalTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<InstantEvalTraceRowsErasedEvent>({
        aggregateType: INSTANT_EVAL_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: INSTANT_EVAL_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: INSTANT_EVAL_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:instant-eval:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordInstantEvalTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.instant_eval.record_trace_rows_erase_failed" as const;

const recordInstantEvalTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordInstantEvalTraceRowsEraseFailedCommandData = z.infer<
  typeof recordInstantEvalTraceRowsEraseFailedCommandDataSchema
>;

const instantEvalTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(INSTANT_EVAL_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(INSTANT_EVAL_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type InstantEvalTraceRowsEraseFailedEvent = z.infer<
  typeof instantEvalTraceRowsEraseFailedEventSchema
>;

/** One event per marked event: a chunk marked again by a retry and failing again records again. */
class RecordInstantEvalTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordInstantEvalTraceRowsEraseFailedCommandData>,
  InstantEvalTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordInstantEvalTraceRowsEraseFailedCommandDataSchema,
    "Record that Instant Eval gave up erasing its judgments of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordInstantEvalTraceRowsEraseFailedCommandData>,
  ): InstantEvalTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<InstantEvalTraceRowsEraseFailedEvent>({
        aggregateType: INSTANT_EVAL_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: INSTANT_EVAL_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: INSTANT_EVAL_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:instant-eval:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordInstantEvalTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** One marked chunk as the peer subscriber delivers it, with the bound's attempt count. */
export type InstantEvalTraceErasureDelivery = {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
};

export type InstantEvalTraceErasurePipeline = StaticPipelineDefinition<
  InstantEvalTraceRowsErasedEvent | InstantEvalTraceRowsEraseFailedEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordInstantEvalTraceRowsErasedCommandData }
  | {
      name: "recordTraceRowsEraseFailed";
      payload: RecordInstantEvalTraceRowsEraseFailedCommandData;
    }
>;

export function buildInstantEvalTraceErasurePipeline({
  eraseMarkedTraces,
}: {
  eraseMarkedTraces: (delivery: InstantEvalTraceErasureDelivery) => Promise<void>;
}): InstantEvalTraceErasurePipeline {
  return definePipeline({
    name: INSTANT_EVAL_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: INSTANT_EVAL_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([instantEvalTraceRowsErasedEventSchema, instantEvalTraceRowsEraseFailedEventSchema])
    .withCommand("recordTraceRowsErased", RecordInstantEvalTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordInstantEvalTraceRowsEraseFailedCommand)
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

export const instantEvalTraceErasureEventing = defineEventingModule({
  pipeline: INSTANT_EVAL_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<InstantEvalRepositories, InstantEvalModule>) =>
    app.traceErasurePipeline(),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
