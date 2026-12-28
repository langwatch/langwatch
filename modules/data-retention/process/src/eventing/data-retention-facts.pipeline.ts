/**
 * data_retention_facts: data-retention records what it did to a project's data; peers follow it
 * from their own side (§9), so data-retention holds no peer of theirs.
 * Spec: modules/data-retention/specs/data-retention-service.feature
 */
import {
  DATA_RETENTION_FACTS_PIPELINE_NAME,
  DATA_RETENTION_PROJECT_AGGREGATE_TYPE,
} from "@langwatch/data-retention-contract";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
} from "@langwatch/trace-contract";

import type { DataRetentionModule } from "../app/data-retention.app.ts";
import type { DataRetentionRepositories } from "../repositories/data-retention.repositories.ts";
import {
  type DataRetentionTraceRowsEraseFailedEvent,
  type DataRetentionTraceRowsErasedEvent,
  dataRetentionTraceRowsEraseFailedEventSchema,
  dataRetentionTraceRowsErasedEventSchema,
  RecordDataRetentionTraceRowsEraseFailedCommand,
  type RecordDataRetentionTraceRowsEraseFailedCommandData,
  RecordDataRetentionTraceRowsErasedCommand,
  type RecordDataRetentionTraceRowsErasedCommandData,
  RecordRetentionAppliedToExistingDataCommand,
  type RecordRetentionAppliedToExistingDataCommandData,
  type RetentionAppliedToExistingDataEvent,
  retentionAppliedToExistingDataEventSchema,
} from "./data-retention-facts.commands.ts";

/** One delivery of trace's marked chunk; the event id and attempt bound the retries (ADR-217). */
export type DataRetentionTraceErasureDelivery = {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
};

/** Erases data-retention's pins of a chunk trace marked for erasure (ADR-217), then records it. */
type DataRetentionTraceErasureHandler = (
  delivery: DataRetentionTraceErasureDelivery,
) => Promise<void>;

export type DataRetentionFactsPipeline = StaticPipelineDefinition<
  | RetentionAppliedToExistingDataEvent
  | DataRetentionTraceRowsErasedEvent
  | DataRetentionTraceRowsEraseFailedEvent,
  Record<string, Projection>,
  | {
      name: "recordRetentionAppliedToExistingData";
      payload: RecordRetentionAppliedToExistingDataCommandData;
    }
  | { name: "recordTraceRowsErased"; payload: RecordDataRetentionTraceRowsErasedCommandData }
  | {
      name: "recordTraceRowsEraseFailed";
      payload: RecordDataRetentionTraceRowsEraseFailedCommandData;
    }
>;

export function buildDataRetentionFactsPipeline({
  eraseMarkedTraces,
}: {
  eraseMarkedTraces: DataRetentionTraceErasureHandler;
}): DataRetentionFactsPipeline {
  return definePipeline({
    name: DATA_RETENTION_FACTS_PIPELINE_NAME,
    aggregate: defineAggregate({ type: DATA_RETENTION_PROJECT_AGGREGATE_TYPE }),
  })
    .withEvents([
      retentionAppliedToExistingDataEventSchema,
      dataRetentionTraceRowsErasedEventSchema,
      dataRetentionTraceRowsEraseFailedEventSchema,
    ])
    .withCommand(
      "recordRetentionAppliedToExistingData",
      RecordRetentionAppliedToExistingDataCommand,
    )
    .withCommand("recordTraceRowsErased", RecordDataRetentionTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordDataRetentionTraceRowsEraseFailedCommand)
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

export const dataRetentionFactsEventing = defineEventingModule({
  pipeline: DATA_RETENTION_FACTS_PIPELINE_NAME,
  build: ({ app }: EventingSetup<DataRetentionRepositories, DataRetentionModule>) =>
    app.factsPipeline(),
  connect: ({ app, commands }) => app.connectFacts(commands),
});
