/**
 * @vitest-environment node
 * The guard around a trace fold's store is transparent for a trace that still exists, and lets
 * neither the store nor the fold cache keep a state of an erased one.
 * Spec: modules/trace/specs/trace-removal.feature
 */
import {
  createTenantId,
  type FoldProjectionStore,
  RedisCachedFoldStore,
} from "@langwatch/eventing";
import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import { TraceErasedWriteService } from "../../features/removal/services/trace-erased-write.service.ts";
import { MemoryTraceErasureStorageRepository } from "../../repositories/memory/memory.trace-erasure-storage.repository.ts";
import { MemoryTraceRemovalRepository } from "../../repositories/memory/memory.trace-removal.repository.ts";
import { erasedTraceFoldStore } from "../erased-trace.store.ts";

type State = { spans: number; digest?: string };

const TRIAGE = "triage";
const SALES = "sales";

const at = ({ traceId, tenantId = TRIAGE }: { traceId: string; tenantId?: string }) => ({
  aggregateId: traceId,
  tenantId: createTenantId(tenantId),
});

/** The guard as the pipeline composes it: around the fold cache, around the durable store. */
async function cachedStore() {
  const durable: string[] = [];
  const keep = (state: State, context: { aggregateId: string; tenantId: unknown }) =>
    durable.push(`${String(context.tenantId)}/${context.aggregateId}`);
  const keyspace = memoryRedisStore();
  const removals = MemoryTraceRemovalRepository.create();
  await removals.insertRows({
    tenantId: TRIAGE,
    rows: [
      {
        tenantId: TRIAGE,
        traceId: "trace-gone",
        state: "deleted",
        occurredAt: 0,
        removedAt: 0,
        removedByUserId: "user-ana",
        eraseAt: null,
        requestId: "traceerasure_1",
        updatedAt: 0,
      },
    ],
  });
  const guarded = erasedTraceFoldStore<State>({
    store: new RedisCachedFoldStore<State>(
      {
        get: async () => ({ kind: "empty" }),
        store: async (state, context) => void keep(state, context),
        storeBatch: async (entries) => {
          for (const { state, context } of entries) keep(state, context);
        },
      },
      memoryRedisDouble({ store: keyspace }),
      { keyPrefix: "test" },
    ),
    erasedWrites: TraceErasedWriteService.create({
      removals,
      storage: MemoryTraceErasureStorageRepository.create(),
    }),
  });
  return { guarded, durable, cached: () => [...keyspace.strings.keys()] };
}

/** A store that stamps what it wrote on the state it answers, as the analytics fold's does. */
function stampingStore() {
  const written: State[] = [];
  const store: FoldProjectionStore<State> = {
    get: async () => ({ kind: "empty" }),
    store: async (state) => {
      written.push(state);
      return { ...state, digest: "rows-1" };
    },
  };
  const guarded = erasedTraceFoldStore({
    store,
    erasedWrites: TraceErasedWriteService.create({
      removals: MemoryTraceRemovalRepository.create(),
      storage: MemoryTraceErasureStorageRepository.create(),
    }),
  });
  return { guarded, written };
}

describe("erasedTraceFoldStore", () => {
  describe("given a trace that was never deleted", () => {
    it("writes the state and answers what the store under it answered", async () => {
      const { guarded, written } = stampingStore();

      const answer = await guarded.store(
        { spans: 1 },
        { aggregateId: "trace-1", tenantId: createTenantId("triage") },
      );

      expect(written).toEqual([{ spans: 1 }]);
      expect(answer).toEqual({ spans: 1, digest: "rows-1" });
    });
  });

  describe("given an erased trace, behind the fold cache", () => {
    it("keeps its late state out of the store and out of the cache", async () => {
      const { guarded, durable, cached } = await cachedStore();

      await guarded.store({ spans: 1 }, at({ traceId: "trace-gone" }));
      await guarded.store({ spans: 1 }, at({ traceId: "trace-kept" }));

      expect(durable).toEqual(["triage/trace-kept"]);
      expect(cached()).toEqual(["fold:test:triage:trace-kept"]);
    });

    it("keeps it out of both on a replay, whose batch spans projects", async () => {
      const { guarded, durable, cached } = await cachedStore();

      await guarded.replayTier?.().storeBatch?.([
        { state: { spans: 1 }, context: at({ traceId: "trace-gone" }) },
        { state: { spans: 1 }, context: at({ traceId: "trace-gone", tenantId: SALES }) },
        { state: { spans: 1 }, context: at({ traceId: "trace-kept" }) },
      ]);

      const kept = ["sales/trace-gone", "triage/trace-kept"];
      expect(durable.toSorted()).toEqual(kept);
      expect(cached().toSorted()).toEqual(kept.map((key) => `fold:test:${key.replace("/", ":")}`));
    });
  });
});
