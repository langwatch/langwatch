/**
 * Share stops serving a cached share page once trace records a trace archived, restored or
 * marked for erasure, so the next open reads the trace as it is now (ADR-217 §4).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import {
  TRACE_ARCHIVED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  TRACE_RESTORED_EVENT_TYPE,
  traceArchivedEventDataSchema,
  traceErasureTracesMarkedEventDataSchema,
  traceRestoredEventDataSchema,
} from "@langwatch/trace-contract";

import type { ShareModule } from "../app/share.app.ts";
import type { ShareRepositories } from "../repositories/share.repositories.ts";
import type { ShareRemovedTraceService } from "../services/share-removed-trace.service.ts";

const SHARE_TRACE_REMOVAL_HOLDS_PIPELINE_NAME = "share_trace_removal_holds" as const;

export type ShareTraceRemovalHoldsPipeline = StaticPipelineDefinition<never>;

export function buildShareTraceRemovalHoldsPipeline({
  shares,
}: {
  shares: Pick<ShareRemovedTraceService, "holdRemovedTracePayloads">;
}): ShareTraceRemovalHoldsPipeline {
  return (
    definePipeline({
      name: SHARE_TRACE_REMOVAL_HOLDS_PIPELINE_NAME,
      // `global`: share appends no events of its own here; it only reacts to trace's facts.
      aggregate: defineAggregate({ type: "global" }),
    })
      .withEvents([])
      // A hold is idempotent: a redelivery only restarts it.
      .withPeerSubscriber("shareHoldArchivedTracePayloads", {
        eventType: TRACE_ARCHIVED_EVENT_TYPE,
        data: traceArchivedEventDataSchema,
        handle: ({ projectId, traces }) =>
          shares.holdRemovedTracePayloads({
            projectId,
            traceIds: traces.map((removed) => removed.traceId),
          }),
      })
      .withPeerSubscriber("shareHoldRestoredTracePayloads", {
        eventType: TRACE_RESTORED_EVENT_TYPE,
        data: traceRestoredEventDataSchema,
        handle: ({ projectId, traceIds }) =>
          shares.holdRemovedTracePayloads({ projectId, traceIds }),
      })
      .withPeerSubscriber("shareHoldErasedTracePayloads", {
        eventType: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
        data: traceErasureTracesMarkedEventDataSchema,
        handle: ({ projectId, traceIds }) =>
          shares.holdRemovedTracePayloads({ projectId, traceIds }),
      })
      .build()
  );
}

export const shareTraceRemovalHoldsEventing = defineEventingModule({
  pipeline: SHARE_TRACE_REMOVAL_HOLDS_PIPELINE_NAME,
  build: ({ app }: EventingSetup<ShareRepositories, ShareModule>) =>
    app.traceRemovalHoldsPipeline(),
});
