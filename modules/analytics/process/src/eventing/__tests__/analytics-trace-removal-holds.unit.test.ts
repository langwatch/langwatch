/**
 * @vitest-environment node
 * Trace's removal facts, delivered by eventing's in-memory runtime to analytics' own lanes.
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
import { InProcessTenantStatementLimiter } from "@langwatch/limiter";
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

import { analyticsTestAuthz } from "../../repositories/__tests__/analytics-proof.fixture.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { AnalyticsService } from "../../services/analytics.service.ts";
import { buildAnalyticsTraceRemovalHoldsPipeline } from "../analytics-trace-removal-holds.pipeline.ts";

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

/** Analytics' pipeline beside trace's on one runtime, over the memory hold repository. */
function harness() {
  const { analytics, evaluations, traceRemovalHolds } = MemoryAnalyticsRepositories.create();
  const service = AnalyticsService.create({
    repository: analytics,
    evaluationRepository: evaluations.open({ defaultRetentionDays: () => 90 }),
    authz: analyticsTestAuthz(),
    protectionsFor: async () => ({ canSeeCapturedInput: true }),
    tenantLimiter: new InProcessTenantStatementLimiter({
      maxConcurrent: 4,
      maxQueued: 64,
      waitTimeoutMs: 45_000,
      metricsInstance: "trace-removal-holds-test",
      overloadErrorFactory: { create: ({ cause }: { cause: unknown }) => cause },
    }),
    traceRemovalHolds,
  });
  const eventing = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
  runtimes.push(eventing);
  const trace = eventing.register(traceStandIn());
  eventing.register(buildAnalyticsTraceRemovalHoldsPipeline({ analytics: service }));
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
  const held = () => traceRemovalHolds.findHeld({ projectIds: ["project-1", "project-2"] });
  return { record, held };
}

describe("analytics' trace removal holds", () => {
  describe.each([ARCHIVED, RESTORED, MARKED])("when trace records $type", (recorded) => {
    /** @scenario "A chart read just before an archive does not show the trace from its cache" */
    it("holds the cached answers of the fact's project and no other", async () => {
      const { record, held } = harness();
      expect(await held()).toEqual([]);

      await record(recorded);

      await vi.waitFor(async () => expect(await held()).toEqual(["project-1"]));
    });
  });
});
