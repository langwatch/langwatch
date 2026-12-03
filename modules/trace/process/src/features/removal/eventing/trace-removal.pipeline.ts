import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type RetentionPolicyResolver,
} from "@langwatch/eventing";
import {
  traceRowsErasedEventDataSchema,
  traceRowsEraseFailedEventDataSchema,
} from "@langwatch/trace-contract";

import type { TraceModule } from "../../../app/trace.app.ts";
import type { TraceErasureRequestRepository } from "../repositories/trace-erasure-request.repository.ts";
import {
  peerTraceErasureOwners,
  TRACE_ERASURE_OWNER_FACTS,
} from "../rules/trace-erasure-owners.rules.ts";
import type { TraceErasureJobService } from "../services/trace-erasure-job.service.ts";
import type { TraceErasureNotificationService } from "../services/trace-erasure-notification.service.ts";
import type { TraceErasureRecoveryService } from "../services/trace-erasure-recovery.service.ts";
import {
  CompleteTraceErasureCommand,
  MarkErasureTracesCommand,
  RecordErasingStartedCommand,
  RecordErasureFailedCommand,
  RecordTracesArchivedCommand,
  RecordTracesErasedCommand,
  RecordTracesRestoredCommand,
  RequestTraceErasureCommand,
  RetryTraceErasureCommand,
} from "./trace-removal.commands.ts";
import {
  TRACE_ERASURE_AGGREGATE_TYPE,
  TRACE_ERASURE_PIPELINE_NAME,
  TRACE_REMOVAL_AGGREGATE_TYPE,
  TRACE_REMOVAL_PIPELINE_NAME,
  traceArchivedEventSchema,
  traceErasureCompletedEventSchema,
  traceErasureErasingStartedEventSchema,
  traceErasureFailedEventSchema,
  traceErasureRequestedEventSchema,
  traceErasureRetriedEventSchema,
  traceErasureTracesErasedEventSchema,
  traceErasureTracesMarkedEventSchema,
  traceRestoredEventSchema,
} from "./trace-removal.events.ts";
import {
  TraceErasureMarksMapProjection,
  traceErasureRequestProjection,
  TraceRemovalsMapProjection,
} from "./trace-removals.projection.ts";
import type { TraceRemovalsStore } from "./trace-removals.store.ts";

const ERASE_MARKED_TRACES_SUBSCRIBER = "eraseMarkedTraces";
const COMPLETE_ERASED_REQUEST_SUBSCRIBER = "completeErasedRequest";
const ERASE_MARKED_TRACE_MEDIA_SUBSCRIBER = "eraseMarkedTraceMedia";
const NOTIFY_ERASURE_COMPLETED_SUBSCRIBER = "notifyErasureCompleted";

type TraceRemovalPipelineDeps = {
  store: TraceRemovalsStore;
  retention?: RetentionPolicyResolver | undefined;
};

function removalPipeline({ store, retention }: TraceRemovalPipelineDeps) {
  const pipeline = definePipeline({
    name: TRACE_REMOVAL_PIPELINE_NAME,
    aggregate: defineAggregate({ type: TRACE_REMOVAL_AGGREGATE_TYPE }),
  })
    .withEvents([traceArchivedEventSchema, traceRestoredEventSchema])
    .withCommand("recordTracesArchived", RecordTracesArchivedCommand)
    .withCommand("recordTracesRestored", RecordTracesRestoredCommand)
    .withClickHouseMapProjection(TraceRemovalsMapProjection.create({ store }));
  return retention === undefined ? pipeline : pipeline.withRetention(retention);
}

export type TraceRemovalPipelineDefinition = ReturnType<
  ReturnType<typeof removalPipeline>["build"]
>;

/** trace_removal: archive and restore, one event per chunk, mapped into `trace_removals`. */
export function buildTraceRemovalPipeline(
  deps: TraceRemovalPipelineDeps,
): TraceRemovalPipelineDefinition {
  return removalPipeline(deps).build();
}

type TraceErasurePipelineDeps = {
  store: TraceRemovalsStore;
  requests: TraceErasureRequestRepository;
  job: Pick<
    TraceErasureJobService,
    "completeWhenErased" | "eraseMarkedMedia" | "recordOwnerErased" | "recordOwnerFailed"
  >;
  recovery: Pick<TraceErasureRecoveryService, "eraseMarkedChunk">;
  notifications: Pick<TraceErasureNotificationService, "notifyRequester">;
};

function erasurePipeline({
  store,
  requests,
  job,
  recovery,
  notifications,
}: TraceErasurePipelineDeps) {
  const pipeline = definePipeline({
    name: TRACE_ERASURE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: TRACE_ERASURE_AGGREGATE_TYPE }),
  })
    .withEvents([
      traceErasureRequestedEventSchema,
      traceErasureTracesMarkedEventSchema,
      traceErasureErasingStartedEventSchema,
      traceErasureTracesErasedEventSchema,
      traceErasureCompletedEventSchema,
      traceErasureFailedEventSchema,
      traceErasureRetriedEventSchema,
    ])
    .withCommand("requestErasure", RequestTraceErasureCommand)
    .withCommand("markTraces", MarkErasureTracesCommand)
    .withCommand("recordErasingStarted", RecordErasingStartedCommand)
    .withCommand("recordTracesErased", RecordTracesErasedCommand)
    .withCommand("completeErasure", CompleteTraceErasureCommand)
    .withCommand("recordErasureFailed", RecordErasureFailedCommand)
    .withCommand("retryErasure", RetryTraceErasureCommand)
    .withClickHouseMapProjection(TraceErasureMarksMapProjection.create({ store }))
    .withPostgresProjection(traceErasureRequestProjection({ requests }))
    .withEventSubscriber(ERASE_MARKED_TRACES_SUBSCRIBER, {
      name: ERASE_MARKED_TRACES_SUBSCRIBER,
      eventTypes: [traceErasureTracesMarkedEventSchema.shape.type.value],
      // The full definition form: its context carries the delivery attempt the bound reads.
      handle: async (event, context) => {
        if (event.type !== traceErasureTracesMarkedEventSchema.shape.type.value) return;
        await recovery.eraseMarkedChunk({
          marked: event.data,
          markedEventId: event.id,
          deliveryAttempt: context.deliveryAttempt,
        });
      },
    })
    .withEventSubscriber(COMPLETE_ERASED_REQUEST_SUBSCRIBER, {
      events: [traceErasureTracesErasedEventSchema.shape.type.value],
      handler: async (event, context) => {
        if (event.type !== traceErasureTracesErasedEventSchema.shape.type.value) return;
        await job.completeWhenErased({ organizationId: context.tenantId, erased: event.data });
      },
    })
    .withEventSubscriber(NOTIFY_ERASURE_COMPLETED_SUBSCRIBER, {
      events: [traceErasureCompletedEventSchema.shape.type.value],
      handler: async (event, context) => {
        if (event.type !== traceErasureCompletedEventSchema.shape.type.value) return;
        await notifications.notifyRequester({
          organizationId: context.tenantId,
          completed: event.data,
        });
      },
    })
    .withEventSubscriber(ERASE_MARKED_TRACE_MEDIA_SUBSCRIBER, {
      name: ERASE_MARKED_TRACE_MEDIA_SUBSCRIBER,
      eventTypes: [traceErasureTracesMarkedEventSchema.shape.type.value],
      handle: async (event, context) => {
        if (event.type !== traceErasureTracesMarkedEventSchema.shape.type.value) return;
        await job.eraseMarkedMedia({
          marked: event.data,
          markedEventId: event.id,
          deliveryAttempt: context.deliveryAttempt,
        });
      },
    });
  // Each peer owner's own facts, folded as its progress or failure; owners react to
  // `traces_marked` (§9.1).
  for (const owner of peerTraceErasureOwners()) {
    const lane = owner.replaceAll("-", "_");
    pipeline.withPeerSubscriber(`record_${lane}_rows_erased`, {
      eventType: TRACE_ERASURE_OWNER_FACTS[owner].erased,
      data: traceRowsErasedEventDataSchema,
      handle: (fact) => job.recordOwnerErased({ owner, fact }),
    });
    pipeline.withPeerSubscriber(`record_${lane}_rows_erase_failed`, {
      eventType: TRACE_ERASURE_OWNER_FACTS[owner].failed,
      data: traceRowsEraseFailedEventDataSchema,
      handle: (fact) => job.recordOwnerFailed({ owner, fact }),
    });
  }
  return pipeline;
}

export type TraceErasurePipelineDefinition = ReturnType<
  ReturnType<typeof erasurePipeline>["build"]
>;

/**
 * trace_erasure: one GDPR request per aggregate, tenant the organization. Marks hide traces at
 * once; the worker erases each chunk, completes the request when every owner is done (§9.1) and
 * emails the requester. A chunk out of retries reads failed until retried. Events kept forever.
 */
export function buildTraceErasurePipeline(
  deps: TraceErasurePipelineDeps,
): TraceErasurePipelineDefinition {
  return erasurePipeline(deps).build();
}

export const traceRemovalEventing = defineEventingModule({
  pipeline: TRACE_REMOVAL_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, TraceModule>) => app.traceRemovalPipeline(),
  connect: ({ app, commands }) => app.connectTraceRemoval(commands),
});

export const traceErasureEventing = defineEventingModule({
  pipeline: TRACE_ERASURE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<never, TraceModule>) => app.traceErasurePipeline(),
  connect: ({ app, commands }) => app.connectTraceErasure(commands),
});
