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
/**
 * scenario_trace_erasure: Scenario's part of a GDPR erasure (ADR-217). It reacts to trace's marked
 * chunk, erases its own simulation runs and records `lw.scenario.trace_rows_erased`, or
 * `lw.scenario.trace_rows_erase_failed` once its retries ran out; trace folds both.
 */
import {
  SCENARIO_TRACE_ERASURE_AGGREGATE_TYPE,
  SCENARIO_TRACE_ERASURE_EVENT_VERSION,
  SCENARIO_TRACE_ERASURE_PIPELINE_NAME,
  SCENARIO_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  SCENARIO_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/scenario-contract";
import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type { ScenarioModule } from "../app/scenario.app.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.scenario.record_trace_rows_erased" as const;
const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.scenario.record_trace_rows_erase_failed" as const;

const recordScenarioTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordScenarioTraceRowsErasedCommandData = z.infer<
  typeof recordScenarioTraceRowsErasedCommandDataSchema
>;

const recordScenarioTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordScenarioTraceRowsEraseFailedCommandData = z.infer<
  typeof recordScenarioTraceRowsEraseFailedCommandDataSchema
>;

const scenarioTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SCENARIO_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(SCENARIO_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type ScenarioTraceRowsErasedEvent = z.infer<typeof scenarioTraceRowsErasedEventSchema>;

const scenarioTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(SCENARIO_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(SCENARIO_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type ScenarioTraceRowsEraseFailedEvent = z.infer<typeof scenarioTraceRowsEraseFailedEventSchema>;

/**
 * The runs an erasure attempt found, kept before it erases any event: one whose projection was
 * refused has no row, so once its events are gone only this fact names it for a retry.
 */
export const scenarioTraceRunsFoundEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal("lw.scenario.trace_runs_found"),
  version: z.literal(SCENARIO_TRACE_ERASURE_EVENT_VERSION),
  data: z.object({
    requestId: z.string().min(1),
    projectId: z.string().min(1),
    chunkIndex: z.number().int().nonnegative(),
    runIds: z.array(z.string().min(1)).min(1),
  }),
});
export type ScenarioTraceRunsFoundEvent = z.infer<typeof scenarioTraceRunsFoundEventSchema>;

/** One event per attempt that found one no earlier attempt recorded. */
export function scenarioTraceRunsFound(
  data: ScenarioTraceRunsFoundEvent["data"],
): ScenarioTraceRunsFoundEvent {
  return EventUtils.createEvent<ScenarioTraceRunsFoundEvent>({
    aggregateType: SCENARIO_TRACE_ERASURE_AGGREGATE_TYPE,
    aggregateId: data.requestId,
    tenantId: createTenantId(data.projectId),
    type: "lw.scenario.trace_runs_found",
    version: SCENARIO_TRACE_ERASURE_EVENT_VERSION,
    data,
    metadata: {},
  });
}

type ScenarioTraceErasureEvent =
  | ScenarioTraceRunsFoundEvent
  | ScenarioTraceRowsErasedEvent
  | ScenarioTraceRowsEraseFailedEvent;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordScenarioTraceRowsErasedCommand implements CommandHandler<
  Command<RecordScenarioTraceRowsErasedCommandData>,
  ScenarioTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordScenarioTraceRowsErasedCommandDataSchema,
    "Record that Scenario erased its simulation runs for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordScenarioTraceRowsErasedCommandData>,
  ): ScenarioTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<ScenarioTraceRowsErasedEvent>({
        aggregateType: SCENARIO_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: SCENARIO_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: SCENARIO_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:scenario:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordScenarioTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/** One event per marked delivery that gave up: a retry's second failure is a new fact. */
class RecordScenarioTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordScenarioTraceRowsEraseFailedCommandData>,
  ScenarioTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordScenarioTraceRowsEraseFailedCommandDataSchema,
    "Record that Scenario gave up erasing its simulation runs for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordScenarioTraceRowsEraseFailedCommandData>,
  ): ScenarioTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<ScenarioTraceRowsEraseFailedEvent>({
        aggregateType: SCENARIO_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: SCENARIO_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: SCENARIO_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:scenario:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordScenarioTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** The marked chunk with the delivery it arrived on. */
export interface ScenarioMarkedTraceErasure {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
}

export type ScenarioTraceErasurePipeline = StaticPipelineDefinition<
  ScenarioTraceErasureEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordScenarioTraceRowsErasedCommandData }
  | { name: "recordTraceRowsEraseFailed"; payload: RecordScenarioTraceRowsEraseFailedCommandData }
>;

export function buildScenarioTraceErasurePipeline({
  eraseMarkedTraces,
  retention,
}: {
  eraseMarkedTraces: (input: ScenarioMarkedTraceErasure) => Promise<void>;
  retention: RetentionPolicyResolver;
}): ScenarioTraceErasurePipeline {
  return definePipeline({
    name: SCENARIO_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: SCENARIO_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([
      scenarioTraceRunsFoundEventSchema,
      scenarioTraceRowsErasedEventSchema,
      scenarioTraceRowsEraseFailedEventSchema,
    ])
    .withRetention(retention)
    .withCommand("recordTraceRowsErased", RecordScenarioTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordScenarioTraceRowsEraseFailedCommand)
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

export const scenarioTraceErasureEventing = defineEventingModule({
  pipeline: SCENARIO_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app, eventStore }: EventingSetup<never, ScenarioModule>) =>
    app.traceErasurePipeline({ eventStore }),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
