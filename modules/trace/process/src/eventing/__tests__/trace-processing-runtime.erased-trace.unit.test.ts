import { createTenantId } from "@langwatch/eventing";
import { MemoryEventing } from "@langwatch/eventing/testing";
/**
 * @vitest-environment node
 * Work the queue still holds when a trace is deleted forever (ADR-217 §9): a span whose first
 * write ClickHouse refused is retried after the erasure deleted the trace's rows.
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TRACE_ERASURE_OWNER_DELAY_MS } from "@langwatch/trace-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ownProof,
  ownProofAuthorizer,
} from "../../__tests__/support/authorization-proofs.fixture.ts";
import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import { MemorySpanAnalyticsRepository } from "../../repositories/memory/memory.span-analytics.repository.ts";
import { MemorySpanStorageRepository } from "../../repositories/memory/memory.span-storage.repository.ts";
import { MemoryTraceSpanStore } from "../../repositories/memory/memory.trace-span.store.ts";
import { MemoryTraceRepositories } from "../../repositories/memory/memory.trace.repositories.ts";
import {
  type TraceProcessingPipelineInput,
  TraceProcessingRuntimeAdapter,
} from "../trace-processing-runtime.pipeline.ts";
import { createSpanReceivedEvent } from "./trace-summary-test.fixtures.ts";

type Input = TraceProcessingPipelineInput;
type Peers = Input["peers"];

const RETENTION = { traces: 30, scenarios: 30, experiments: 30 };
const TENANT = "triage";
const ERASED = "aaaa0000000000000000000000000001";
const KEPT = "bbbb0000000000000000000000000002";

function worker() {
  const eventing = MemoryEventing.createStepped();
  const spanAnalytics = MemorySpanAnalyticsRepository.create();
  const spans = MemoryTraceSpanStore.create();
  const repositories = {
    ...MemoryTraceRepositories.create(),
    spanStorage: MemorySpanStorageRepository.create(spans),
    spanAnalytics,
  };
  const pipeline = eventing.runtime.register(
    TraceProcessingRuntimeAdapter.create({
      role: "worker",
      authorizeFoldRead: ownProofAuthorizer,
      tokenizer: createApiFixture<Input["tokenizer"]>(),
      peers: createApiFixture<Peers>({
        dataRetention: createApiFixture<Peers["dataRetention"]>({
          getPlatformDefaultRetentionDays: () => 30,
          getResolvedForProject: async () => RETENTION,
        }),
      }),
      repositories,
      canonicalisation: TraceCanonicalisationService.create(),
      spool: createApiFixture<Input["spool"]>(),
      commands: createApiFixture<Input["commands"]>(),
      findSummary: async () => null,
      recordTrackedEvent: async () => undefined,
      broadcast: createApiFixture<Input["broadcast"]>(),
      milestones: createApiFixture<Input["milestones"]>(),
    }).build({ participation: "consume" }),
  );

  return {
    queue: eventing.queue,
    /** The project's `deleted` row, written when the person confirms the erasure. */
    markDeleted: (traceId: string) =>
      repositories.removals.insertRows({
        tenantId: TENANT,
        rows: [
          {
            tenantId: TENANT,
            traceId,
            state: "deleted",
            occurredAt: 0,
            removedAt: 0,
            removedByUserId: "user-ana",
            eraseAt: null,
            requestId: "traceerasure_1",
            updatedAt: 0,
          },
        ],
      }),
    storeSpan: (traceId: string) =>
      pipeline.service.storeEvents(
        [createSpanReceivedEvent({ tenantId: TENANT, traceId, eventId: `event-${traceId}` })],
        { tenantId: createTenantId(TENANT) },
      ),
    stored: async (traceId: string) => {
      const read = { authorization: ownProof({ projectId: TENANT }), traceId };
      return {
        spans: spans.findByTrace({ tenantId: TENANT, traceId }).length,
        summary: (await repositories.summaryProjection.findByTraceId(read)) !== null,
        analytics: (await repositories.analyticsProjection.findByTraceId(read)) !== null,
        spanAnalytics: spanAnalytics.appended.filter((row) => row.traceId === traceId).length,
      };
    },
    events: async (traceId: string) =>
      (await eventing.eventsOf({ tenantId: TENANT, aggregateType: "trace", aggregateId: traceId }))
        .length,
  };
}

const NOTHING = { spans: 0, summary: false, analytics: false, spanAnalytics: 0 };
const EVERYTHING = { spans: 1, summary: true, analytics: true, spanAnalytics: 1 };

describe("the worker's trace pipeline", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("given a project that erased a trace before, and two traces the queue still holds", () => {
    describe("when one is deleted forever before the worker writes its rows", () => {
      /** @scenario A span still queued when its trace was deleted is never stored */
      it("writes none of the erased trace's rows and all of the other's", async () => {
        const { queue, markDeleted, storeSpan, stored } = worker();
        await markDeleted("cccc0000000000000000000000000003");
        await storeSpan(ERASED);
        await storeSpan(KEPT);
        expect(await stored(ERASED)).toEqual(NOTHING);

        await markDeleted(ERASED);
        vi.advanceTimersByTime(TRACE_ERASURE_OWNER_DELAY_MS);
        await queue.drain({ rounds: 3 });

        expect(await stored(ERASED)).toEqual(NOTHING);
        expect(await stored(KEPT)).toEqual(EVERYTHING);
      });
    });

    describe("when a command queued before the deletion records its event after it", () => {
      /** @scenario A trace event recorded after its trace was deleted is not stored */
      it("stores no event of the erased trace and keeps the other's", async () => {
        const { markDeleted, storeSpan, events } = worker();
        await markDeleted(ERASED);

        await storeSpan(ERASED);
        await storeSpan(KEPT);

        expect(await events(ERASED)).toBe(0);
        expect(await events(KEPT)).toBe(1);
      });
    });
  });
});
