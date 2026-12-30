/**
 * automation_trace_erasure: Automation's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1).
 * It reacts to trace's marked chunk, erases its own sent-alert records of those traces and
 * records `lw.automation.trace_rows_erased`, which trace folds as this owner's progress.
 */
import {
  AUTOMATION_TRACE_ERASURE_AGGREGATE_TYPE,
  AUTOMATION_TRACE_ERASURE_EVENT_VERSION,
  AUTOMATION_TRACE_ERASURE_PIPELINE_NAME,
  AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/automation-contract";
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
import { z } from "zod";

import type { AutomationModule } from "../app/automation.app.ts";
import type { AutomationRepositories } from "../repositories/automation.repositories.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.automation.record_trace_rows_erased" as const;
const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.automation.record_trace_rows_erase_failed" as const;

const recordAutomationTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordAutomationTraceRowsErasedCommandData = z.infer<
  typeof recordAutomationTraceRowsErasedCommandDataSchema
>;

const recordAutomationTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordAutomationTraceRowsEraseFailedCommandData = z.infer<
  typeof recordAutomationTraceRowsEraseFailedCommandDataSchema
>;

const automationTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(AUTOMATION_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type AutomationTraceRowsErasedEvent = z.infer<typeof automationTraceRowsErasedEventSchema>;

const automationTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(AUTOMATION_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type AutomationTraceRowsEraseFailedEvent = z.infer<
  typeof automationTraceRowsEraseFailedEventSchema
>;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordAutomationTraceRowsErasedCommand implements CommandHandler<
  Command<RecordAutomationTraceRowsErasedCommandData>,
  AutomationTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordAutomationTraceRowsErasedCommandDataSchema,
    "Record that automation erased its sent-alert records of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordAutomationTraceRowsErasedCommandData>,
  ): AutomationTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<AutomationTraceRowsErasedEvent>({
        aggregateType: AUTOMATION_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: AUTOMATION_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:automation:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordAutomationTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/** One failure per marked delivery: a retry's later failure is recorded again. */
class RecordAutomationTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordAutomationTraceRowsEraseFailedCommandData>,
  AutomationTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordAutomationTraceRowsEraseFailedCommandDataSchema,
    "Record that automation gave up erasing its sent-alert records of a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordAutomationTraceRowsEraseFailedCommandData>,
  ): AutomationTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<AutomationTraceRowsEraseFailedEvent>({
        aggregateType: AUTOMATION_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: AUTOMATION_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:automation:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordAutomationTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** One marked chunk as the peer subscriber delivers it, with the bound's attempt count. */
export type AutomationTraceErasureDelivery = {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
};

export type AutomationTraceErasurePipeline = StaticPipelineDefinition<
  AutomationTraceRowsErasedEvent | AutomationTraceRowsEraseFailedEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordAutomationTraceRowsErasedCommandData }
  | { name: "recordTraceRowsEraseFailed"; payload: RecordAutomationTraceRowsEraseFailedCommandData }
>;

export function buildAutomationTraceErasurePipeline({
  eraseMarkedTraces,
}: {
  eraseMarkedTraces: (delivery: AutomationTraceErasureDelivery) => Promise<void>;
}): AutomationTraceErasurePipeline {
  return definePipeline({
    name: AUTOMATION_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: AUTOMATION_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([automationTraceRowsErasedEventSchema, automationTraceRowsEraseFailedEventSchema])
    .withCommand("recordTraceRowsErased", RecordAutomationTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordAutomationTraceRowsEraseFailedCommand)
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

export const automationTraceErasureEventing = defineEventingModule({
  pipeline: AUTOMATION_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<AutomationRepositories, AutomationModule>) =>
    app.traceErasurePipeline(),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
