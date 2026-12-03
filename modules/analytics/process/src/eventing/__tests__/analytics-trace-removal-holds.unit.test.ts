/**
 * @vitest-environment node
 * @unit
 * @see modules/trace/specs/trace-removal.feature
 */
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  TRACE_ARCHIVED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  TRACE_RESTORED_EVENT_TYPE,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { buildAnalyticsTraceRemovalHoldsPipeline } from "../analytics-trace-removal-holds.pipeline.ts";

const PIPELINE = "analytics_trace_removal_holds";

const FACTS = [
  {
    lane: "analyticsHoldArchivedTraceAnswers",
    type: TRACE_ARCHIVED_EVENT_TYPE,
    data: {
      projectId: "project-1",
      archivedByUserId: "user-ana",
      traces: [{ traceId: "trace-1", occurredAt: 1_000, eraseAt: null }],
    },
  },
  {
    lane: "analyticsHoldRestoredTraceAnswers",
    type: TRACE_RESTORED_EVENT_TYPE,
    data: { projectId: "project-1", restoredByUserId: "user-ana", traceIds: ["trace-1"] },
  },
  {
    lane: "analyticsHoldErasedTraceAnswers",
    type: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
    data: {
      requestId: "request-1",
      organizationId: "organization-1",
      projectId: "project-1",
      requestedByUserId: "user-ana",
      traceIds: ["trace-1"],
      chunk: { index: 0, count: 1 },
    },
  },
] as const;

function event({ type, data }: { type: string; data: object }): Event {
  return {
    id: `${type}-1`,
    aggregateId: "project-1",
    aggregateType: "trace_removal",
    tenantId: createTenantId("project-1"),
    createdAt: 2_000,
    occurredAt: 2_000,
    type,
    version: "2026-12-02",
    data,
  };
}

function mountedLanes(held: string[]): Map<string, EventSubscriberDefinition> {
  const pipeline = buildAnalyticsTraceRemovalHoldsPipeline({
    analytics: {
      holdRemovedTraceAnswers: async ({ projectId }) => void held.push(projectId),
    },
  });
  const lanes = new Map<string, EventSubscriberDefinition>();
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber),
  });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  return lanes;
}

describe("analytics' trace removal holds", () => {
  describe.each(FACTS)("when trace records $type", ({ lane, type, data }) => {
    /** @scenario "A chart read just before an archive does not show the trace from its cache" */
    it("holds the cached answers of the fact's project", async () => {
      const held: string[] = [];
      const definition = mountedLanes(held).get(`${PIPELINE}.${lane}`);
      if (!definition) throw new Error(`no ${lane} lane mounted`);

      await definition.handle(event({ type, data }), {
        tenantId: "project-1",
        aggregateId: "project-1",
      });

      expect(definition.eventTypes).toEqual([type]);
      expect(held).toEqual(["project-1"]);
    });
  });
});
