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
import { TRACE_ERASURE_FIRST_RUN_MS } from "../rules/trace-removal.rules.ts";
import type { TraceErasureJobService } from "../services/trace-erasure-job.service.ts";
import type { TraceErasureMarkingService } from "../services/trace-erasure-marking.service.ts";
import type { TraceErasureNotificationService } from "../services/trace-erasure-notification.service.ts";
import type { TraceErasureRecoveryService } from "../services/trace-erasure-recovery.service.ts";
import {
  CompleteTraceErasureCommand,
  FinishErasureMarkingCommand,
  MarkErasureTracesCommand,
  RecordErasingStartedCommand,
  RecordErasureFailedCommand,
  RecordMarkingFailedCommand,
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
  traceErasureMarkingFailedEventSchema,
  traceErasureMarkingFinishedEventSchema,
  traceErasureRequestedEventSchema,
  traceErasureRetriedEventSchema,
  traceErasureTracesErasedEventSchema,
  traceErasureTracesMarkedEventSchema,
  type TraceErasureEvent,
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
const MARK_PERSONS_TRACES_SUBSCRIBER = "markPersonsTraces";
const COMPLETE_MARKED_REQUEST_SUBSCRIBER = "completeMarkedRequest";
const NOTIFY_ERASURE_COMPLETED_SUBSCRIBER = "notifyErasureCompleted";

/**
 * The request's row skips an event accepted before the last one it folded, so every command of a
 * request runs in one lane: owners finish at the same moment, and a skipped one never reaches Done.
 */
const IN_ORDER = { serializeByAggregate: true } as const;

function markingLane(event: TraceErasureEvent): string {
  const request = `${event.aggregateType}:${String(event.aggregateId)}`;
  if (event.type !== traceErasureTracesMarkedEventSchema.shape.type.value) return request;
  return `${request}:${event.data.projectId}`;
}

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
    | "completeWhenErased"
    | "completeWhenMarked"
    | "eraseMarkedMedia"
    | "recordOwnerErased"
    | "recordOwnerFailed"
  >;
  recovery: Pick<TraceErasureRecoveryService, "eraseMarkedChunk">;
  marking: Pick<TraceErasureMarkingService, "markRequested" | "markAfter" | "markRetried">;
  notifications: Pick<TraceErasureNotificationService, "notifyRequester">;
};

function erasurePipeline({
  store,
  requests,
  job,
  recovery,
  marking,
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
      traceErasureMarkingFinishedEventSchema,
      traceErasureMarkingFailedEventSchema,
    ])
    .withCommand("requestErasure", RequestTraceErasureCommand, IN_ORDER)
    .withCommand("markTraces", MarkErasureTracesCommand, IN_ORDER)
    .withCommand("recordErasingStarted", RecordErasingStartedCommand, IN_ORDER)
    .withCommand("recordTracesErased", RecordTracesErasedCommand, IN_ORDER)
    .withCommand("completeErasure", CompleteTraceErasureCommand, IN_ORDER)
    .withCommand("recordErasureFailed", RecordErasureFailedCommand, IN_ORDER)
    .withCommand("retryErasure", RetryTraceErasureCommand, IN_ORDER)
    .withCommand("finishMarking", FinishErasureMarkingCommand, IN_ORDER)
    .withCommand("recordMarkingFailed", RecordMarkingFailedCommand, IN_ORDER)
    .withClickHouseMapProjection(TraceErasureMarksMapProjection.create({ store }))
    .withPostgresProjection(traceErasureRequestProjection({ requests }))
    .withEventSubscriber(MARK_PERSONS_TRACES_SUBSCRIBER, {
      name: MARK_PERSONS_TRACES_SUBSCRIBER,
      eventTypes: [
        traceErasureRequestedEventSchema.shape.type.value,
        traceErasureTracesMarkedEventSchema.shape.type.value,
        traceErasureRetriedEventSchema.shape.type.value,
      ],
      handle: async (event, context) => {
        const delivery = {
          causeEventId: event.id,
          deliveryAttempt: context.deliveryAttempt,
        };
        if (event.type === traceErasureRequestedEventSchema.shape.type.value) {
          await marking.markRequested({ requested: event.data, delivery });
        } else if (event.type === traceErasureTracesMarkedEventSchema.shape.type.value) {
          await marking.markAfter({ marked: event.data, delivery });
        } else if (event.type === traceErasureRetriedEventSchema.shape.type.value) {
          const organizationId = context.tenantId;
          await marking.markRetried({ organizationId, retried: event.data, delivery });
        }
      },
      // A lane per project, so one project's failing page never holds back the others' marking.
      options: { groupKeyFn: markingLane },
    })
    .withEventSubscriber(COMPLETE_MARKED_REQUEST_SUBSCRIBER, {
      events: [traceErasureMarkingFinishedEventSchema.shape.type.value],
      handler: async (event, context) => {
        if (event.type !== traceErasureMarkingFinishedEventSchema.shape.type.value) return;
        await job.completeWhenMarked({ organizationId: context.tenantId, finished: event.data });
      },
    })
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
      options: { delay: TRACE_ERASURE_FIRST_RUN_MS },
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
      options: { delay: TRACE_ERASURE_FIRST_RUN_MS },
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
