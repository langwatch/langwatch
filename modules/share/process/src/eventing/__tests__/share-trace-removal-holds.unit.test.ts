/**
 * @vitest-environment node
 * Trace's removal facts, delivered by eventing's in-memory runtime to share's own lanes.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSchema,
  EventSourcing,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import {
  TRACE_ARCHIVED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  TRACE_RESTORED_EVENT_TYPE,
  traceArchivedEventDataSchema,
  traceErasureTracesMarkedEventDataSchema,
  traceRestoredEventDataSchema,
} from "@langwatch/trace-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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

const PROTECTIONS = { canSeeCosts: true };
const PAYLOAD = { trace: "as shared" };

const fact = <Type extends string, Data extends z.ZodTypeAny>(type: Type, data: Data) =>
  z.object({ ...EventSchema.shape, type: z.literal(type), data });

const REMOVAL_FACTS = [
  fact(TRACE_ARCHIVED_EVENT_TYPE, traceArchivedEventDataSchema),
  fact(TRACE_RESTORED_EVENT_TYPE, traceRestoredEventDataSchema),
  fact(TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE, traceErasureTracesMarkedEventDataSchema),
] as const;
type RemovalFact = z.infer<(typeof REMOVAL_FACTS)[number]>;
type FactBody<Fact> = Fact extends RemovalFact ? Pick<Fact, "type" | "data"> : never;
type RecordedFact = FactBody<RemovalFact>;

const ARCHIVED: RecordedFact = {
  type: TRACE_ARCHIVED_EVENT_TYPE,
  data: {
    projectId: "project-1",
    archivedByUserId: "user-ana",
    traces: [{ traceId: "trace-1", occurredAt: 1_000, eraseAt: null }],
  },
};

const RESTORED: RecordedFact = {
  type: TRACE_RESTORED_EVENT_TYPE,
  data: { projectId: "project-1", restoredByUserId: "user-ana", traceIds: ["trace-1"] },
};

const MARKED: RecordedFact = {
  type: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "organization-1",
    projectId: "project-1",
    requestedByUserId: "user-ana",
    traceIds: ["trace-2"],
    chunk: { index: 0, count: 1 },
  },
};

/** Trace's removal pipeline as its contract names the facts; a peer reads their type and data. */
function traceStandIn() {
  return definePipeline({
    name: "trace_removal_stand_in",
    aggregate: defineAggregate({ type: "trace_removal" }),
  })
    .withEvents([...REMOVAL_FACTS])
    .build();
}

const runtimes: EventSourcing[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
});

/** Share's pipeline beside trace's, over cached share pages of trace-1, trace-2 and trace-3. */
async function harness() {
  const repositories = MemoryShareRepositories.create();
  const shares = ShareService.create({
    repository: repositories.shares,
    dataRetention: createShareTestDataRetention(),
    permissions: createShareTestAuthz(),
    projects: createShareTestProjects(),
    cache: repositories.cache,
    pictures: createShareTestStoredObjects(),
  });
  const tokens = new Map<string, string>();
  const tokenOf = (traceId: string) => {
    const token = tokens.get(traceId);
    if (token === undefined) throw new Error(`no link to ${traceId}`);
    return token;
  };
  const cachePage = (traceId: string) =>
    shares.cachePayload({ token: tokenOf(traceId), protections: PROTECTIONS, payload: PAYLOAD });
  const cachedPage = (traceId: string): Promise<unknown> =>
    shares.findCachedPayload({ token: tokenOf(traceId), protections: PROTECTIONS });
  for (const traceId of ["trace-1", "trace-2", "trace-3"]) {
    const link = await shares.createShare({
      projectId: "project-1",
      resourceType: "TRACE",
      resourceId: traceId,
    });
    tokens.set(traceId, link.token);
    await cachePage(traceId);
  }
  const eventing = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
  runtimes.push(eventing);
  const trace = eventing.register(traceStandIn());
  eventing.register(
    buildShareTraceRemovalHoldsPipeline({
      shares: ShareRemovedTraceService.create({
        repository: repositories.shares,
        cache: repositories.cache,
      }),
    }),
  );
  const record = (recorded: RecordedFact) =>
    trace.service.storeEvents(
      [
        {
          id: `${recorded.type}-1`,
          aggregateId: "project-1",
          aggregateType: "trace_removal",
          tenantId: createTenantId("project-1"),
          createdAt: 2_000,
          occurredAt: 2_000,
          version: "2026-12-02",
          ...recorded,
        },
      ],
      { tenantId: createTenantId("project-1") },
    );
  return { record, cachePage, cachedPage };
}

describe("share's trace removal holds", () => {
  describe.each([ARCHIVED, RESTORED])("when trace records $type for a trace", (recorded) => {
    /** @scenario "A share link opened just before an archive does not show the trace from its cache" */
    it("stops serving that trace's cached share page and keeps the others", async () => {
      const { record, cachedPage } = await harness();
      expect(await cachedPage("trace-1")).toEqual(PAYLOAD);

      await record(recorded);

      await vi.waitFor(async () => expect(await cachedPage("trace-1")).toBeNull());
      expect(await cachedPage("trace-2")).toEqual(PAYLOAD);
      expect(await cachedPage("trace-3")).toEqual(PAYLOAD);
    });
  });

  describe("when a share page of an archived trace is cached again", () => {
    /** @scenario "A share link opened just before an archive does not show the trace from its cache" */
    it("caches no page for that link while the hold lasts", async () => {
      const { record, cachePage, cachedPage } = await harness();
      await record(ARCHIVED);
      await vi.waitFor(async () => expect(await cachedPage("trace-1")).toBeNull());

      await cachePage("trace-1");

      expect(await cachedPage("trace-1")).toBeNull();
    });
  });

  describe("when trace marks a chunk of traces for erasure", () => {
    /** @scenario "A share link opened just before an archive does not show the trace from its cache" */
    it("stops serving the marked trace's cached share page", async () => {
      const { record, cachedPage } = await harness();

      await record(MARKED);

      await vi.waitFor(async () => expect(await cachedPage("trace-2")).toBeNull());
      expect(await cachedPage("trace-1")).toEqual(PAYLOAD);
    });
  });
});
