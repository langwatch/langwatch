import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defineAggregate } from "../../domain/definitions.ts";
import { createTenantId } from "../../domain/tenantId.ts";
import type { Event } from "../../domain/types.ts";
import { sealPipelineDefinition } from "../../pipeline/sealedPipeline.ts";
import { definePipeline } from "../../pipeline/staticBuilder.ts";
import { MemoryFoldStore } from "../../projections/__tests__/memoryFoldStore.fixture.ts";
import { decodeFoldCacheEntry } from "../../projections/foldCache/foldCacheEntry.ts";
import type {
  FoldProjectionDefinition,
  FoldProjectionStore,
} from "../../projections/foldProjection.types.ts";
import type { MapProjectionDefinition } from "../../projections/mapProjection.types.ts";
import { RedisCachedFoldStore } from "../../projections/redisCachedFoldStore.ts";
import type { RetentionPolicyResolver } from "../../runtime.types.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import type { ReplayEvent } from "../replayEventSource.ts";
import { FoldAccumulator } from "../replayExecutor.ts";
import { replayLeanOf, replayProjectionsOf } from "../replayProjections.ts";

const COUNTED = "test.counted";
const IGNORED = "test.ignored";
const eventSchemas = [
  testEventSchema(COUNTED, z.object({ note: z.string() })),
  testEventSchema(IGNORED, z.object({ note: z.string() })),
] as const;
type PipelineEvent = z.infer<(typeof eventSchemas)[number]>;

function durableStore(): MemoryFoldStore<{ count: number }> {
  return new MemoryFoldStore<{ count: number }>();
}

function countFold(
  store: FoldProjectionStore<{ count: number }>,
): FoldProjectionDefinition<{ count: number }, PipelineEvent> & { readonly name: "counts" } {
  return {
    name: "counts",
    version: "2026-09-28",
    eventTypes: [COUNTED],
    init: () => ({ count: 0 }),
    apply: (state) => ({ count: state.count + 1 }),
    store,
    LastEventOccurredAtKey: "LastEventOccurredAt",
  };
}

function notesMap(targetTable?: string): MapProjectionDefinition<
  { note: string },
  PipelineEvent
> & {
  readonly name: "notes";
} {
  return {
    name: "notes",
    eventTypes: [COUNTED],
    map: (event) => ({ note: event.data.note }),
    store: { append: vi.fn() },
    ...(targetTable === undefined ? {} : { targetTable }),
  };
}

function pipelineOver(input: {
  fold: FoldProjectionDefinition<{ count: number }, PipelineEvent> & { readonly name: "counts" };
  map: MapProjectionDefinition<{ note: string }, PipelineEvent> & { readonly name: "notes" };
  prepare?: (event: PipelineEvent) => PipelineEvent;
  retention?: RetentionPolicyResolver;
}) {
  const builder = definePipeline({
    name: "test_processing",
    aggregate: defineAggregate({ type: "test_aggregate" }),
  })
    .withEvents(eventSchemas)
    .withClickHouseFoldProjection(input.fold)
    .withClickHouseMapProjection(input.map);
  const prepared = input.prepare
    ? builder.withProjectionPayloadPreparation(input.prepare)
    : builder;
  const retained = input.retention ? prepared.withRetention(input.retention) : prepared;
  return sealPipelineDefinition(retained.build());
}

function eventOf(type: string, note: string): Event {
  return {
    id: `event-${note}`,
    aggregateId: "aggregate-1",
    aggregateType: "test_aggregate",
    tenantId: createTenantId("tenant-1"),
    createdAt: 1000,
    occurredAt: 1000,
    version: "2026-09-28",
    type,
    data: { note },
  };
}

describe("replayProjectionsOf()", () => {
  describe("when a fold's store is Redis-cached", () => {
    /** @scenario "A replay rebuilds a Redis-cached fold through its durable store" */
    it("rebuilds through the durable tier behind the cache and replaces the cached entry", async () => {
      const durable = durableStore();
      const keyspace = memoryRedisStore();
      const cacheKey = "fold:test:tenant-1:aggregate-1";
      keyspace.strings.set(cacheKey, "stale");
      const redis = memoryRedisDouble({ store: keyspace });
      const cached = new RedisCachedFoldStore(durable, redis, { keyPrefix: "test" });
      const { projections } = replayProjectionsOf([
        pipelineOver({ fold: countFold(cached), map: notesMap() }),
      ]);
      const accumulator = projections[0]?.open((fold) => new FoldAccumulator(fold));
      const replayed = ({ note, createdAt }: { note: string; createdAt: number }): ReplayEvent => ({
        ...eventOf(COUNTED, note),
        createdAt,
        timestamp: createdAt,
        idempotencyKey: `key-${note}`,
      });

      accumulator?.apply(replayed({ note: "late", createdAt: 2000 }));
      accumulator?.apply(replayed({ note: "early", createdAt: 1000 }));
      await accumulator?.flush();

      const address = { tenantId: createTenantId("tenant-1"), aggregateId: "aggregate-1" };
      const rebuilt = { state: { count: 2 }, appliedEventIds: ["key-early", "key-late"] };
      expect(durable.versionsOf(address)).toEqual([{ ...rebuilt, isReplay: true }]);
      expect(decodeFoldCacheEntry(keyspace.strings.get(cacheKey) ?? "")).toMatchObject(rebuilt);
    });
  });

  describe("when a fold is replayed over the run's mixed events", () => {
    it("folds only the events its pipeline's type admits", () => {
      const { projections } = replayProjectionsOf([
        pipelineOver({ fold: countFold(durableStore()), map: notesMap() }),
      ]);

      const count = projections[0]?.open((fold) =>
        [eventOf(COUNTED, "a"), eventOf(IGNORED, "b"), eventOf(COUNTED, "c")].reduce(
          (state, event) => fold.apply(state, event),
          fold.init(),
        ),
      );
      expect(count).toEqual({ count: 2 });
    });
  });

  describe("when a map's owner declares its target table", () => {
    /** @scenario "A map projection's owner names the table a replay optimizes" */
    it("carries the table for the post-replay OPTIMIZE", () => {
      const { mapProjections } = replayProjectionsOf([
        pipelineOver({ fold: countFold(durableStore()), map: notesMap("stored_notes") }),
      ]);

      expect(mapProjections[0]).toMatchObject({
        projectionName: "notes",
        pipelineName: "test_processing",
        pauseKey: "test_processing/handler/notes",
        targetTable: "stored_notes",
      });
    });
  });

  describe("when the pipeline declares each tenant's retention", () => {
    /** @scenario "A replayed lane stamps the retention its pipeline declares" */
    it("carries the pipeline's resolver on each of its lanes", () => {
      const retention: RetentionPolicyResolver = { resolve: async () => ({ days: 30 }) };
      const { projections, mapProjections } = replayProjectionsOf([
        pipelineOver({ fold: countFold(durableStore()), map: notesMap(), retention }),
      ]);

      expect(projections[0]?.retentionPolicyResolver).toBe(retention);
      expect(mapProjections[0]?.retentionPolicyResolver).toBe(retention);
    });
  });

  describe("when a map declares no target table", () => {
    /** @scenario "A map projection's owner names the table a replay optimizes" */
    it("names none, so the rebuild optimizes nothing", () => {
      const { mapProjections } = replayProjectionsOf([
        pipelineOver({ fold: countFold(durableStore()), map: notesMap() }),
      ]);

      expect(mapProjections[0]?.targetTable).toBeUndefined();
    });
  });
});

describe("replayLeanOf()", () => {
  const replayed: ReplayEvent = {
    ...eventOf(COUNTED, "full"),
    timestamp: 1000,
    idempotencyKey: "event-full",
  };

  describe("when the declaring pipeline prepares events for its projections", () => {
    it("leans the replayed event as live dispatch does", () => {
      const lean = replayLeanOf([
        pipelineOver({
          fold: countFold(durableStore()),
          map: notesMap(),
          prepare: (event) => ({ ...event, data: { note: "lean" } }),
        }),
      ]);

      expect(lean(replayed).data).toEqual({ note: "lean" });
    });
  });

  describe("when no pipeline prepares events", () => {
    it("returns the event unchanged", () => {
      const lean = replayLeanOf([
        pipelineOver({ fold: countFold(durableStore()), map: notesMap() }),
      ]);

      expect(lean(replayed)).toBe(replayed);
    });
  });
});
