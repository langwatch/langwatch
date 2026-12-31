/**
 * coding_agent_trace_erasure: Coding Agent's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1).
 * On trace's marked chunk it erases its own per-trace session rows and records the erased fact,
 * or the failed fact once its retries ran out; trace folds both.
 */
import {
  CODING_AGENT_TRACE_ERASURE_AGGREGATE_TYPE,
  CODING_AGENT_TRACE_ERASURE_EVENT_VERSION,
  CODING_AGENT_TRACE_ERASURE_PIPELINE_NAME,
  CODING_AGENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  CODING_AGENT_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/coding-agent-contract";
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
  type RetentionPolicyResolver,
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

import type { CodingAgentModule } from "../app/coding-agent.app.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.coding_agent.record_trace_rows_erased" as const;
const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.coding_agent.record_trace_rows_erase_failed" as const;

const recordCodingAgentTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordCodingAgentTraceRowsErasedCommandData = z.infer<
  typeof recordCodingAgentTraceRowsErasedCommandDataSchema
>;

const recordCodingAgentTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordCodingAgentTraceRowsEraseFailedCommandData = z.infer<
  typeof recordCodingAgentTraceRowsEraseFailedCommandDataSchema
>;

const codingAgentTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(CODING_AGENT_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(CODING_AGENT_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type CodingAgentTraceRowsErasedEvent = z.infer<typeof codingAgentTraceRowsErasedEventSchema>;

const codingAgentTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(CODING_AGENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(CODING_AGENT_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type CodingAgentTraceRowsEraseFailedEvent = z.infer<
  typeof codingAgentTraceRowsEraseFailedEventSchema
>;

/**
 * The sessions an erasure attempt found, kept before it erases any event: one whose projection was
 * refused has no row, so once its events are gone only this fact names it for a retry.
 */
export const codingAgentTraceSessionsFoundEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal("lw.coding_agent.trace_sessions_found"),
  version: z.literal(CODING_AGENT_TRACE_ERASURE_EVENT_VERSION),
  data: z.object({
    requestId: z.string().min(1),
    projectId: z.string().min(1),
    chunkIndex: z.number().int().nonnegative(),
    sessionIds: z.array(z.string().min(1)).min(1),
  }),
});
export type CodingAgentTraceSessionsFoundEvent = z.infer<
  typeof codingAgentTraceSessionsFoundEventSchema
>;

/** One event per attempt that found one no earlier attempt recorded. */
export function codingAgentTraceSessionsFound(
  data: CodingAgentTraceSessionsFoundEvent["data"],
): CodingAgentTraceSessionsFoundEvent {
  return EventUtils.createEvent<CodingAgentTraceSessionsFoundEvent>({
    aggregateType: CODING_AGENT_TRACE_ERASURE_AGGREGATE_TYPE,
    aggregateId: data.requestId,
    tenantId: createTenantId(data.projectId),
    type: "lw.coding_agent.trace_sessions_found",
    version: CODING_AGENT_TRACE_ERASURE_EVENT_VERSION,
    data,
    metadata: {},
  });
}

type CodingAgentTraceErasureEvent =
  | CodingAgentTraceSessionsFoundEvent
  | CodingAgentTraceRowsErasedEvent
  | CodingAgentTraceRowsEraseFailedEvent;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordCodingAgentTraceRowsErasedCommand implements CommandHandler<
  Command<RecordCodingAgentTraceRowsErasedCommandData>,
  CodingAgentTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordCodingAgentTraceRowsErasedCommandDataSchema,
    "Record that Coding Agent erased its per-trace session rows for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordCodingAgentTraceRowsErasedCommandData>,
  ): CodingAgentTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<CodingAgentTraceRowsErasedEvent>({
        aggregateType: CODING_AGENT_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: CODING_AGENT_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: CODING_AGENT_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:coding-agent:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordCodingAgentTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/** One event per marked delivery that gave up: a retry's second failure is a new fact. */
class RecordCodingAgentTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordCodingAgentTraceRowsEraseFailedCommandData>,
  CodingAgentTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordCodingAgentTraceRowsEraseFailedCommandDataSchema,
    "Record that Coding Agent gave up erasing its per-trace session rows for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordCodingAgentTraceRowsEraseFailedCommandData>,
  ): CodingAgentTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<CodingAgentTraceRowsEraseFailedEvent>({
        aggregateType: CODING_AGENT_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: CODING_AGENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: CODING_AGENT_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:coding-agent:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordCodingAgentTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** The marked chunk with the delivery it arrived on. */
export interface CodingAgentMarkedTraceErasure {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
}

export type CodingAgentTraceErasurePipeline = StaticPipelineDefinition<
  CodingAgentTraceErasureEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordCodingAgentTraceRowsErasedCommandData }
  | {
      name: "recordTraceRowsEraseFailed";
      payload: RecordCodingAgentTraceRowsEraseFailedCommandData;
    }
>;

export function buildCodingAgentTraceErasurePipeline({
  eraseMarkedTraces,
  retention,
}: {
  eraseMarkedTraces: (input: CodingAgentMarkedTraceErasure) => Promise<void>;
  retention: RetentionPolicyResolver;
}): CodingAgentTraceErasurePipeline {
  return definePipeline({
    name: CODING_AGENT_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: CODING_AGENT_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([
      codingAgentTraceSessionsFoundEventSchema,
      codingAgentTraceRowsErasedEventSchema,
      codingAgentTraceRowsEraseFailedEventSchema,
    ])
    .withRetention(retention)
    .withCommand("recordTraceRowsErased", RecordCodingAgentTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordCodingAgentTraceRowsEraseFailedCommand)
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

export const codingAgentTraceErasureEventing = defineEventingModule({
  pipeline: CODING_AGENT_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app, eventStore }: EventingSetup<never, CodingAgentModule>) =>
    app.traceErasurePipeline({ eventStore }),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
