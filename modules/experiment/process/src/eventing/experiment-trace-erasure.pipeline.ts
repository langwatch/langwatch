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
 * experiment_trace_erasure: Experiment's part of a GDPR erasure (ADR-217). It reacts to trace's
 * marked chunk, erases its own run items and records `lw.experiment.trace_rows_erased`, or
 * `lw.experiment.trace_rows_erase_failed` once its retries ran out; trace folds both.
 */
import {
  EXPERIMENT_TRACE_ERASURE_AGGREGATE_TYPE,
  EXPERIMENT_TRACE_ERASURE_EVENT_VERSION,
  EXPERIMENT_TRACE_ERASURE_PIPELINE_NAME,
  EXPERIMENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  EXPERIMENT_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/experiment-contract";
import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type { ExperimentModule } from "../app/experiment.app.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.experiment.record_trace_rows_erased" as const;
const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.experiment.record_trace_rows_erase_failed" as const;

const recordExperimentTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordExperimentTraceRowsErasedCommandData = z.infer<
  typeof recordExperimentTraceRowsErasedCommandDataSchema
>;

const recordExperimentTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordExperimentTraceRowsEraseFailedCommandData = z.infer<
  typeof recordExperimentTraceRowsEraseFailedCommandDataSchema
>;

const experimentTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EXPERIMENT_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(EXPERIMENT_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type ExperimentTraceRowsErasedEvent = z.infer<typeof experimentTraceRowsErasedEventSchema>;

const experimentTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EXPERIMENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(EXPERIMENT_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type ExperimentTraceRowsEraseFailedEvent = z.infer<
  typeof experimentTraceRowsEraseFailedEventSchema
>;

/**
 * What an erasure attempt found, kept before it erases any event: a run without an experiment has
 * no row and a verdict names no trace, so once events are gone only this fact names the run and
 * the verdicts for a retry.
 */
export const experimentTraceRunsFoundEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal("lw.experiment.trace_runs_found"),
  version: z.literal(EXPERIMENT_TRACE_ERASURE_EVENT_VERSION),
  data: z.object({
    requestId: z.string().min(1),
    projectId: z.string().min(1),
    chunkIndex: z.number().int().nonnegative(),
    /** Aggregate ids of the run pipeline; never a trace's content. */
    runKeys: z.array(z.string().min(1)).min(1),
    /** By run, the ids of the verdict events to erase; a fact stored without them has none. */
    verdicts: z
      .array(z.object({ runKey: z.string().min(1), eventIds: z.array(z.string().min(1)) }))
      .optional(),
  }),
});
export type ExperimentTraceRunsFoundEvent = z.infer<typeof experimentTraceRunsFoundEventSchema>;

/** One event per attempt that found a run or a verdict no earlier attempt recorded. */
export function experimentTraceRunsFound(
  data: ExperimentTraceRunsFoundEvent["data"],
): ExperimentTraceRunsFoundEvent {
  return EventUtils.createEvent<ExperimentTraceRunsFoundEvent>({
    aggregateType: EXPERIMENT_TRACE_ERASURE_AGGREGATE_TYPE,
    aggregateId: data.requestId,
    tenantId: createTenantId(data.projectId),
    type: "lw.experiment.trace_runs_found",
    version: EXPERIMENT_TRACE_ERASURE_EVENT_VERSION,
    data,
    metadata: {},
  });
}

type ExperimentTraceErasureEvent =
  | ExperimentTraceRunsFoundEvent
  | ExperimentTraceRowsErasedEvent
  | ExperimentTraceRowsEraseFailedEvent;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordExperimentTraceRowsErasedCommand implements CommandHandler<
  Command<RecordExperimentTraceRowsErasedCommandData>,
  ExperimentTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordExperimentTraceRowsErasedCommandDataSchema,
    "Record that Experiment erased its run items for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordExperimentTraceRowsErasedCommandData>,
  ): ExperimentTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<ExperimentTraceRowsErasedEvent>({
        aggregateType: EXPERIMENT_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: EXPERIMENT_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: EXPERIMENT_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:experiment:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordExperimentTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/** One event per marked delivery that gave up: a retry's second failure is a new fact. */
class RecordExperimentTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordExperimentTraceRowsEraseFailedCommandData>,
  ExperimentTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordExperimentTraceRowsEraseFailedCommandDataSchema,
    "Record that Experiment gave up erasing its run items for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordExperimentTraceRowsEraseFailedCommandData>,
  ): ExperimentTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<ExperimentTraceRowsEraseFailedEvent>({
        aggregateType: EXPERIMENT_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: EXPERIMENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: EXPERIMENT_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:experiment:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordExperimentTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** The marked chunk with the delivery it arrived on. */
export interface ExperimentMarkedTraceErasure {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
}

export type ExperimentTraceErasurePipeline = StaticPipelineDefinition<
  ExperimentTraceErasureEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordExperimentTraceRowsErasedCommandData }
  | { name: "recordTraceRowsEraseFailed"; payload: RecordExperimentTraceRowsEraseFailedCommandData }
>;

export function buildExperimentTraceErasurePipeline({
  eraseMarkedTraces,
  retention,
}: {
  eraseMarkedTraces: (input: ExperimentMarkedTraceErasure) => Promise<void>;
  retention: RetentionPolicyResolver;
}): ExperimentTraceErasurePipeline {
  return definePipeline({
    name: EXPERIMENT_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: EXPERIMENT_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([
      experimentTraceRunsFoundEventSchema,
      experimentTraceRowsErasedEventSchema,
      experimentTraceRowsEraseFailedEventSchema,
    ])
    .withRetention(retention)
    .withCommand("recordTraceRowsErased", RecordExperimentTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordExperimentTraceRowsEraseFailedCommand)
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

export const experimentTraceErasureEventing = defineEventingModule({
  pipeline: EXPERIMENT_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app, eventStore }: EventingSetup<never, ExperimentModule>) =>
    app.traceErasurePipeline({ eventStore }),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
