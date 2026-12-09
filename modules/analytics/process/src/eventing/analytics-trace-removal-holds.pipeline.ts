/**
 * analytics_trace_removal_holds: once trace records traces archived, restored or marked for
 * erasure, no replica answers that project from a cached series meanwhile (ADR-217 §4).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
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

import type { AnalyticsRepositories } from "../repositories/analytics.repositories.ts";
import type { AnalyticsService } from "../services/analytics.service.ts";

const ANALYTICS_TRACE_REMOVAL_HOLDS_PIPELINE_NAME = "analytics_trace_removal_holds" as const;

export type AnalyticsTraceRemovalHoldsPipeline = StaticPipelineDefinition<never>;

export function buildAnalyticsTraceRemovalHoldsPipeline({
  analytics,
}: {
  analytics: Pick<AnalyticsService, "holdRemovedTraceAnswers">;
}): AnalyticsTraceRemovalHoldsPipeline {
  return (
    definePipeline({
      name: ANALYTICS_TRACE_REMOVAL_HOLDS_PIPELINE_NAME,
      // `global`: analytics appends no events of its own here; it only reacts to trace's facts.
      aggregate: defineAggregate({ type: "global" }),
    })
      .withEvents([])
      // A hold is idempotent: a redelivery only restarts it.
      .withPeerSubscriber("analyticsHoldArchivedTraceAnswers", {
        eventType: TRACE_ARCHIVED_EVENT_TYPE,
        data: traceArchivedEventDataSchema,
        handle: ({ projectId }) => analytics.holdRemovedTraceAnswers({ projectId }),
      })
      .withPeerSubscriber("analyticsHoldRestoredTraceAnswers", {
        eventType: TRACE_RESTORED_EVENT_TYPE,
        data: traceRestoredEventDataSchema,
        handle: ({ projectId }) => analytics.holdRemovedTraceAnswers({ projectId }),
      })
      .withPeerSubscriber("analyticsHoldErasedTraceAnswers", {
        eventType: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
        data: traceErasureTracesMarkedEventDataSchema,
        handle: ({ projectId }) => analytics.holdRemovedTraceAnswers({ projectId }),
      })
      .build()
  );
}

/** What the constructed analytics app lends this pipeline; the contract does not carry it. */
type AnalyticsTraceRemovalHoldsApp = {
  traceRemovalHoldsPipeline(): AnalyticsTraceRemovalHoldsPipeline;
};

function isTraceRemovalHoldsApp(app: unknown): app is AnalyticsTraceRemovalHoldsApp {
  return typeof app === "object" && app !== null && "traceRemovalHoldsPipeline" in app;
}

export const analyticsTraceRemovalHoldsEventing = defineEventingModule({
  pipeline: ANALYTICS_TRACE_REMOVAL_HOLDS_PIPELINE_NAME,
  build: ({ app }: EventingSetup<AnalyticsRepositories, AnalyticsApi>) => {
    if (!isTraceRemovalHoldsApp(app)) {
      throw new TypeError(
        "The analytics trace removal holds require the constructed analytics app",
      );
    }
    return app.traceRemovalHoldsPipeline();
  },
});
