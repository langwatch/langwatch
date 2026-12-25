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

import { NO_ERASURES_TTL_MS } from "../../features/removal/services/trace-erased-ingest.service.ts";
import {
  ERASED_CLEANUP_ATTEMPTS,
  ERASED_RECHECK_AFTER_MS,
  TraceErasedWriteService,
} from "../../features/removal/services/trace-erased-write.service.ts";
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
  const storage = MemoryTraceErasureStorageRepository.create();
  let now = 0;
  let meanwhile = async () => {};
  const keep = async (state: State, context: { aggregateId: string; tenantId: unknown }) => {
    await meanwhile();
    durable.push(`${String(context.tenantId)}/${context.aggregateId}`);
  };
  const keyspace = memoryRedisStore();
  const removals = MemoryTraceRemovalRepository.create();
  const markDeleted = (traceId: string) =>
    removals.insertRows({
      tenantId: TRIAGE,
      rows: [
        {
          tenantId: TRIAGE,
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
    });
  await markDeleted("trace-gone");
  const guarded = erasedTraceFoldStore<State>({
    store: new RedisCachedFoldStore<State>(
      {
        get: async () => ({ kind: "empty" }),
        store: async (state, context) => keep(state, context),
        storeBatch: async (entries) => {
          for (const { state, context } of entries) await keep(state, context);
        },
      },
      memoryRedisDouble({ store: keyspace }),
      { keyPrefix: "test" },
    ),
    erasedWrites: TraceErasedWriteService.create({
      removals,
      storage,
      now: () => now,
      wait: async () => undefined,
    }),
  });
  return {
    guarded,
    durable,
    storage,
    cached: () => [...keyspace.strings.keys()],
    /** Deletes a trace long enough after its last write for the process to look it up again. */
    deleteLater: async (traceId: string) => {
      now += NO_ERASURES_TTL_MS;
      await markDeleted(traceId);
    },
    /** The next writes take long enough for a deletion to overtake them, and one does. */
    deleteDuringWrites: (traceId: string) => {
      meanwhile = async () => {
        now += ERASED_RECHECK_AFTER_MS;
        await markDeleted(traceId);
      };
    },
  };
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

  describe("given a deleted trace whose state is still cached from before", () => {
    /** @scenario A late write of a deleted trace drops the state an earlier write cached */
    it("drops it on the next write, also when its rows cannot be erased", async () => {
      const { guarded, storage, cached, deleteLater } = await cachedStore();
      const context = at({ traceId: "trace-cached" });
      await guarded.store({ spans: 1 }, context);
      expect(cached()).toEqual(["fold:test:triage:trace-cached"]);
      storage.seedRows({ tenantId: TRIAGE, traceId: "trace-cached", rows: 1 });
      await deleteLater("trace-cached");
      storage.failNext();

      await expect(guarded.store({ spans: 2 }, context)).rejects.toThrow(
        "did not answer the delete",
      );

      expect(cached()).toEqual([]);
    });
  });

  describe("given a trace deleted while its state is being stored", () => {
    /** @scenario A state cached by a write its trace's deletion overtakes is dropped */
    it("drops the state the write cached, live and on a replay", async () => {
      const { guarded, storage, cached, deleteDuringWrites } = await cachedStore();
      deleteDuringWrites("trace-late");
      const late = { state: { spans: 1 }, context: at({ traceId: "trace-late" }) };

      await guarded.store(late.state, late.context);
      expect(cached()).toEqual([]);
      deleteDuringWrites("trace-replayed");
      await guarded
        .replayTier?.()
        .storeBatch?.([{ ...late, context: at({ traceId: "trace-replayed" }) }]);

      expect(cached()).toEqual([]);
      expect(storage.erased.map(({ traceIds }) => traceIds)).toEqual([
        ["trace-late"],
        ["trace-replayed"],
      ]);
    });

    it("drops it when the stored rows could not be erased", async () => {
      const { guarded, storage, cached, deleteDuringWrites } = await cachedStore();
      deleteDuringWrites("trace-late");
      storage.failNext(ERASED_CLEANUP_ATTEMPTS);

      await expect(guarded.store({ spans: 1 }, at({ traceId: "trace-late" }))).rejects.toThrow(
        "did not answer the delete",
      );

      expect(cached()).toEqual([]);
    });
  });
});
