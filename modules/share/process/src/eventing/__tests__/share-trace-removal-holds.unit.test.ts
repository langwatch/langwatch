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
  type TraceArchivedEventData,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  createShareTestAuthz,
  createShareTestDataRetention,
  createShareTestProjects,
  createShareTestStoredObjects,
} from "../../app/__tests__/share.fixture.ts";
import { MemoryShareRepositories } from "../../repositories/memory/memory.share.repositories.ts";
import { ShareRemovedTraceService } from "../../services/share-removed-trace.service.ts";
import { ShareService } from "../../services/share.service.ts";
import { buildShareTraceRemovalHoldsPipeline } from "../share-trace-removal-holds.pipeline.ts";

const PIPELINE = "share_trace_removal_holds";
const PROTECTIONS = { canSeeCosts: true };
const PAYLOAD = { trace: "as shared" };

const ARCHIVED: TraceArchivedEventData = {
  projectId: "project-1",
  archivedByUserId: "user-ana",
  traces: [{ traceId: "trace-1", occurredAt: 1_000, eraseAt: null }],
};

const MARKED: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "organization-1",
  projectId: "project-1",
  requestedByUserId: "user-ana",
  traceIds: ["trace-2"],
  chunk: { index: 0, count: 1 },
};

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

/** Three cached share pages in project-1: trace-1, trace-2 and trace-3, which stays. */
async function holdsLanes(): Promise<{
  lanes: Map<string, EventSubscriberDefinition>;
  shares: ShareService;
  tokens: Record<string, string>;
}> {
  const repositories = MemoryShareRepositories.create();
  const shares = ShareService.create({
    repository: repositories.shares,
    dataRetention: createShareTestDataRetention(),
    permissions: createShareTestAuthz(),
    projects: createShareTestProjects(),
    cache: repositories.cache,
    pictures: createShareTestStoredObjects(),
  });
  const tokens: Record<string, string> = {};
  for (const resourceId of ["trace-1", "trace-2", "trace-3"]) {
    const link = await shares.createShare({
      projectId: "project-1",
      resourceType: "TRACE",
      resourceId,
    });
    tokens[resourceId] = link.token;
    await shares.cachePayload({ token: link.token, protections: PROTECTIONS, payload: PAYLOAD });
  }
  const pipeline = buildShareTraceRemovalHoldsPipeline({
    shares: ShareRemovedTraceService.create({
      repository: repositories.shares,
      cache: repositories.cache,
    }),
  });
  const lanes = new Map<string, EventSubscriberDefinition>();
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber),
  });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  return { lanes, shares, tokens };
}

function laneOf(lanes: Map<string, EventSubscriberDefinition>, name: string) {
  const lane = lanes.get(`${PIPELINE}.${name}`);
  if (!lane) throw new Error(`no ${name} lane mounted`);
  return lane;
}

function tokenOf({ tokens, traceId }: { tokens: Record<string, string>; traceId: string }) {
  const token = tokens[traceId];
  if (token === undefined) throw new Error(`no link to ${traceId}`);
  return token;
}

function cachedPage({
  shares,
  tokens,
  traceId,
}: {
  shares: ShareService;
  tokens: Record<string, string>;
  traceId: string;
}): Promise<unknown> {
  return shares.findCachedPayload({
    token: tokenOf({ tokens, traceId }),
    protections: PROTECTIONS,
  });
}

const CONTEXT = { tenantId: "project-1", aggregateId: "project-1" };

describe("share's trace removal holds", () => {
  describe("when trace records a trace archived", () => {
    /** @scenario "A share link opened just before an archive does not show the trace from its cache" */
    it("stops serving that trace's cached share page and keeps the others", async () => {
      const { lanes, shares, tokens } = await holdsLanes();

      await laneOf(lanes, "shareHoldArchivedTracePayloads").handle(
        event({ type: TRACE_ARCHIVED_EVENT_TYPE, data: ARCHIVED }),
        CONTEXT,
      );

      expect(await cachedPage({ shares, tokens, traceId: "trace-1" })).toBeNull();
      expect(await cachedPage({ shares, tokens, traceId: "trace-3" })).toEqual(PAYLOAD);
    });

    /** @scenario "A share link opened just before an archive does not show the trace from its cache" */
    it("caches no page for that link while the hold lasts", async () => {
      const { lanes, shares, tokens } = await holdsLanes();
      await laneOf(lanes, "shareHoldArchivedTracePayloads").handle(
        event({ type: TRACE_ARCHIVED_EVENT_TYPE, data: ARCHIVED }),
        CONTEXT,
      );

      await shares.cachePayload({
        token: tokenOf({ tokens, traceId: "trace-1" }),
        protections: PROTECTIONS,
        payload: PAYLOAD,
      });

      expect(await cachedPage({ shares, tokens, traceId: "trace-1" })).toBeNull();
    });
  });

  describe("when trace marks a chunk of traces for erasure", () => {
    /** @scenario "A share link opened just before an archive does not show the trace from its cache" */
    it("stops serving the marked trace's cached share page", async () => {
      const { lanes, shares, tokens } = await holdsLanes();

      await laneOf(lanes, "shareHoldErasedTracePayloads").handle(
        event({ type: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE, data: MARKED }),
        CONTEXT,
      );

      expect(await cachedPage({ shares, tokens, traceId: "trace-2" })).toBeNull();
      expect(await cachedPage({ shares, tokens, traceId: "trace-1" })).toEqual(PAYLOAD);
    });
  });
});
