// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * governance_trace_erasure: Governance's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1). It reacts to
 * trace's marked chunk, erases its own OCSF events and records `lw.governance.trace_rows_erased`, or
 * `lw.governance.trace_rows_erase_failed` once its retries ran out; trace folds both.
 */
import {
  GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE,
  GOVERNANCE_TRACE_ERASURE_EVENT_VERSION,
  GOVERNANCE_TRACE_ERASURE_PIPELINE_NAME,
  GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/enterprise-governance-contract";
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

import type { GovernanceModule } from "../app/governance.app.ts";

const RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE = "lw.governance.record_trace_rows_erased" as const;
const RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE =
  "lw.governance.record_trace_rows_erase_failed" as const;

const recordGovernanceTraceRowsErasedCommandDataSchema = z.object({
  ...traceRowsErasedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordGovernanceTraceRowsErasedCommandData = z.infer<
  typeof recordGovernanceTraceRowsErasedCommandDataSchema
>;

const recordGovernanceTraceRowsEraseFailedCommandDataSchema = z.object({
  ...traceRowsEraseFailedEventDataSchema.shape,
  tenantId: z.string().min(1),
});
export type RecordGovernanceTraceRowsEraseFailedCommandData = z.infer<
  typeof recordGovernanceTraceRowsEraseFailedCommandDataSchema
>;

const governanceTraceRowsErasedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE),
  version: z.literal(GOVERNANCE_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsErasedEventDataSchema,
});
type GovernanceTraceRowsErasedEvent = z.infer<typeof governanceTraceRowsErasedEventSchema>;

const governanceTraceRowsEraseFailedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE),
  version: z.literal(GOVERNANCE_TRACE_ERASURE_EVENT_VERSION),
  data: traceRowsEraseFailedEventDataSchema,
});
type GovernanceTraceRowsEraseFailedEvent = z.infer<
  typeof governanceTraceRowsEraseFailedEventSchema
>;

type GovernanceTraceErasureEvent =
  | GovernanceTraceRowsErasedEvent
  | GovernanceTraceRowsEraseFailedEvent;

/** One event per request, project and chunk: a redelivered send appends nothing. */
class RecordGovernanceTraceRowsErasedCommand implements CommandHandler<
  Command<RecordGovernanceTraceRowsErasedCommandData>,
  GovernanceTraceRowsErasedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASED_COMMAND_TYPE,
    recordGovernanceTraceRowsErasedCommandDataSchema,
    "Record that Governance erased its OCSF events for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordGovernanceTraceRowsErasedCommandData>,
  ): GovernanceTraceRowsErasedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<GovernanceTraceRowsErasedEvent>({
        aggregateType: GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE,
        version: GOVERNANCE_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:governance:trace_rows_erased`,
      }),
    ];
  }

  static getAggregateId(payload: RecordGovernanceTraceRowsErasedCommandData): string {
    return payload.requestId;
  }
}

/** One event per marked delivery that gave up: a retry's second failure is a new fact. */
class RecordGovernanceTraceRowsEraseFailedCommand implements CommandHandler<
  Command<RecordGovernanceTraceRowsEraseFailedCommandData>,
  GovernanceTraceRowsEraseFailedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_TRACE_ROWS_ERASE_FAILED_COMMAND_TYPE,
    recordGovernanceTraceRowsEraseFailedCommandDataSchema,
    "Record that Governance gave up erasing its OCSF events for a chunk of traces deleted forever",
  );

  handle(
    command: Command<RecordGovernanceTraceRowsEraseFailedCommandData>,
  ): GovernanceTraceRowsEraseFailedEvent[] {
    const { tenantId: _tenantId, ...data } = command.data;
    return [
      EventUtils.createEvent<GovernanceTraceRowsEraseFailedEvent>({
        aggregateType: GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE,
        aggregateId: data.requestId,
        tenantId: createTenantId(command.tenantId),
        type: GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        version: GOVERNANCE_TRACE_ERASURE_EVENT_VERSION,
        data,
        metadata: {},
        idempotencyKey: `${data.requestId}:${data.projectId}:${data.chunkIndex}:governance:trace_rows_erase_failed:${data.markedEventId}`,
      }),
    ];
  }

  static getAggregateId(payload: RecordGovernanceTraceRowsEraseFailedCommandData): string {
    return payload.requestId;
  }
}

/** The marked chunk with the delivery it arrived on. */
export interface GovernanceMarkedTraceErasure {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
}

export type GovernanceTraceErasurePipeline = StaticPipelineDefinition<
  GovernanceTraceErasureEvent,
  Record<string, Projection>,
  | { name: "recordTraceRowsErased"; payload: RecordGovernanceTraceRowsErasedCommandData }
  | { name: "recordTraceRowsEraseFailed"; payload: RecordGovernanceTraceRowsEraseFailedCommandData }
>;

export function buildGovernanceTraceErasurePipeline({
  eraseMarkedTraces,
}: {
  eraseMarkedTraces: (input: GovernanceMarkedTraceErasure) => Promise<void>;
}): GovernanceTraceErasurePipeline {
  return definePipeline({
    name: GOVERNANCE_TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([governanceTraceRowsErasedEventSchema, governanceTraceRowsEraseFailedEventSchema])
    .withCommand("recordTraceRowsErased", RecordGovernanceTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordGovernanceTraceRowsEraseFailedCommand)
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

export const governanceTraceErasureEventing = defineEventingModule({
  pipeline: GOVERNANCE_TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, GovernanceModule>) => app.traceErasurePipeline(),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
