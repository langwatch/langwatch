import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
} from "@langwatch/eventing";
import {
  type ErasedTraceLookup,
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  type TraceErasureTracesMarkedEventData,
  traceErasureTracesMarkedEventDataSchema,
  withoutErasedTraces,
} from "@langwatch/trace-contract";

import type { AnnotationModule } from "../app/annotation.app.ts";
import type { AnnotationRepositories } from "../repositories/annotation.repositories.ts";
import {
  ANNOTATION_AGGREGATE_TYPE,
  ANNOTATION_LIFECYCLE_PIPELINE_NAME,
  annotationCreatedEventSchema,
  annotationDeletedEventSchema,
  annotationScoreDefinedEventSchema,
  annotationScoreRenamedEventSchema,
  annotationTraceRowsEraseFailedEventSchema,
  annotationTraceRowsErasedEventSchema,
  annotationUpdatedEventSchema,
  RecordAnnotationCreatedCommand,
  RecordAnnotationDeletedCommand,
  RecordAnnotationTraceRowsEraseFailedCommand,
  RecordAnnotationTraceRowsErasedCommand,
  RecordAnnotationUpdatedCommand,
  RecordScoreDefinedCommand,
  RecordScoreRenamedCommand,
} from "./annotation-lifecycle.commands.ts";

function lifecycleCommands() {
  return definePipeline({
    name: ANNOTATION_LIFECYCLE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: ANNOTATION_AGGREGATE_TYPE }),
  })
    .withEvents([
      annotationCreatedEventSchema,
      annotationUpdatedEventSchema,
      annotationDeletedEventSchema,
      annotationScoreDefinedEventSchema,
      annotationScoreRenamedEventSchema,
      annotationTraceRowsErasedEventSchema,
      annotationTraceRowsEraseFailedEventSchema,
    ])
    .withCommand("recordAnnotationCreated", RecordAnnotationCreatedCommand)
    .withCommand("recordAnnotationUpdated", RecordAnnotationUpdatedCommand)
    .withCommand("recordAnnotationDeleted", RecordAnnotationDeletedCommand)
    .withCommand("recordScoreDefined", RecordScoreDefinedCommand)
    .withCommand("recordScoreRenamed", RecordScoreRenamedCommand)
    .withCommand("recordTraceRowsErased", RecordAnnotationTraceRowsErasedCommand)
    .withCommand("recordTraceRowsEraseFailed", RecordAnnotationTraceRowsEraseFailedCommand);
}

export type AnnotationLifecyclePipeline = ReturnType<ReturnType<typeof lifecycleCommands>["build"]>;

/** One delivery of trace's marked chunk; the event id and attempt bound the retries (ADR-217). */
export type AnnotationTraceErasureDelivery = {
  marked: TraceErasureTracesMarkedEventData;
  markedEventId: string;
  deliveryAttempt?: number | undefined;
};

/** Erases annotation's rows of a chunk trace marked for erasure (ADR-217), then records it. */
type AnnotationTraceErasureHandler = (delivery: AnnotationTraceErasureDelivery) => Promise<void>;

/** annotation_lifecycle records; trace folds the facts from its own side (§9, round 24 EF-1). */
export function buildAnnotationLifecyclePipeline({
  erasedTraces,
  eraseMarkedTraces,
}: {
  /** Which traces were deleted forever: no fact of an annotation on one is stored (ADR-217 §9). */
  erasedTraces: ErasedTraceLookup;
  eraseMarkedTraces?: AnnotationTraceErasureHandler;
}): AnnotationLifecyclePipeline {
  // Only an annotation's own facts name `traceId`; the failed erasure's fact lists the traces it
  // is about as `traceIds` and must be stored.
  const pipeline = lifecycleCommands().withEventAdmission(({ tenantId, events }) =>
    withoutErasedTraces({
      traces: erasedTraces,
      projectId: tenantId,
      items: events,
      traceIdsOf: ({ data }) => ("traceId" in data ? [data.traceId] : []),
    }),
  );
  if (eraseMarkedTraces) {
    // Trace's marked chunk; annotation erases only its own rows and records its fact (§9.1).
    pipeline.withPeerSubscriber("eraseTraceRows", {
      eventType: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
      data: traceErasureTracesMarkedEventDataSchema,
      options: { delay: TRACE_ERASURE_OWNER_DELAY_MS },
      handle: (marked, context) =>
        eraseMarkedTraces({
          marked,
          markedEventId: context.eventId,
          deliveryAttempt: context.deliveryAttempt,
        }),
    });
  }
  return pipeline.build();
}

export const annotationLifecycleEventing = defineEventingModule({
  pipeline: ANNOTATION_LIFECYCLE_PIPELINE_NAME,
  build: ({ app, eventStore }: EventingSetup<AnnotationRepositories, AnnotationModule>) =>
    app.lifecyclePipeline({ eventStore }),
  connect: ({ app, commands }) => app.connectLifecycleCommands(commands),
});
