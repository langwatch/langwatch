import type * as observabilityModule from "@langwatch/observability";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTenantId } from "../../domain/tenantId.ts";
import { findCachedFoldState } from "../foldCache/foldCacheRead.ts";
import type { FoldProjectionStore } from "../foldProjection.types.ts";
import type { ProjectionStoreContext } from "../projectionStoreContext.ts";
import { RedisCachedFoldStore } from "../redisCachedFoldStore.ts";

// Capture the wrapper's own logger so the TTL-floor clamp can be asserted to
// warn (once), while leaving every other observability export intact.
const { warnSpy } = vi.hoisted(() => ({ warnSpy: vi.fn() }));
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return {
    ...actual,
    createLogger: () => ({
      warn: warnSpy,
      error: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    }),
  };
});

interface TestState {
  count: number;
  UpdatedAt: number;
}

function createInnerStore(durable: TestState | null = { count: 1, UpdatedAt: 100 }) {
  const calls = {
    get: [] as string[],
    store: [] as TestState[],
  };

  const store: FoldProjectionStore<TestState> = {
    async get(aggregateId: string) {
      calls.get.push(aggregateId);
      const folded = durable;
      return folded === null ? { kind: "empty" } : { kind: "folded", state: folded };
    },
    async store(state: TestState) {
      calls.store.push(state);
    },
  };

  return { store, calls };
}

/**
 * An inner store that persists the applied-event-id set next to its state —
 * the durable read-back shape (`getWithApplied`) a store gains under ADR-066.
 */
function createDurableInnerStore({
  state = { count: 1, UpdatedAt: 100 },
  appliedEventIds,
}: {
  state?: TestState | null;
  appliedEventIds: string[];
}) {
  const calls = { get: [] as string[], getWithApplied: [] as string[] };
  const store: FoldProjectionStore<TestState> = {
    async get(aggregateId: string) {
      calls.get.push(aggregateId);
      const folded = state;
      return folded === null ? { kind: "empty" } : { kind: "folded", state: folded };
    },
    async getWithApplied(aggregateId: string) {
      calls.getWithApplied.push(aggregateId);
      return { state, appliedEventIds };
    },
    async store() {},
  };
  return { store, calls };
}

let meter = createRecordingMeterProvider();

beforeEach(() => {
  meter = createRecordingMeterProvider();
  meter.install();
});
afterEach(() => meter.uninstall());

/** The dedup-unavailable counter for `test_table`, read off the recording provider. */
function dedupUnavailableCount(reason: string): number {
  return meter.valueOf("es_fold_dedup_unavailable_total", {
    projection_name: "test_table",
    reason,
  });
}

/** The Redis-operation error counter for `test_table`. */
function redisErrorCount(operation: string): number {
  return meter.valueOf("es_fold_cache_redis_error_total", {
    projection_name: "test_table",
    operation,
  });
}

/** The cache-outcome counter for `test_table`. */
function cacheTotalCount(result: string): number {
  return meter.valueOf("es_fold_cache_total", { projection_name: "test_table", result });
}

function createRedis() {
  const values = new Map<string, { value: string; ttlSeconds: number }>();

  return {
    values,
    get: vi.fn(async (key: string) => values.get(key)?.value ?? null),
    set: vi.fn(async (key: string, value: string, _mode: string, ttlSeconds: number, nx?: "NX") => {
      if (nx === "NX" && values.has(key)) return null;
      values.set(key, { value, ttlSeconds });
      return "OK";
    }),
    del: vi.fn(async (key: string) => (values.delete(key) ? 1 : 0)),
  };
}

const TENANT = createTenantId("tenant-1");
const CONTEXT: ProjectionStoreContext = {
  aggregateId: "agg-1",
  tenantId: TENANT,
};
const CACHE_KEY = `fold:test_table:${String(TENANT)}:agg-1`;

function createStore(redis: ReturnType<typeof createRedis>) {
  return createStoreOver(redis, createInnerStore());
}

function createStoreOver<Inner extends { store: FoldProjectionStore<TestState> }>(
  redis: ReturnType<typeof createRedis>,
  inner: Inner,
) {
  return {
    inner,
    store: new RedisCachedFoldStore<TestState>(inner.store, redis as never, {
      keyPrefix: "test_table",
      ttlSeconds: 3_600,
    }),
  };
}

describe("RedisCachedFoldStore", () => {
  describe("given a cached entry", () => {
    describe("when the fold reads state", () => {
      /** @scenario "A ClickHouse fold evolves the latest cached state" */
      it("returns the cached state without reading the durable store", async () => {
        const redis = createRedis();
        const { store, inner } = createStore(redis);

        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);
        const result = await store.get("agg-1", CONTEXT);

        expect(result).toEqual({ kind: "folded", state: { count: 5, UpdatedAt: 200 } });
        expect(inner.calls.get).toHaveLength(0);
      });
    });
  });

  describe("given a durable store that stamps the state it persists", () => {
    describe("when the fold stores and then reads state", () => {
      it("caches the state the durable store answered, not the one handed in", async () => {
        const redis = createRedis();
        const stamping: FoldProjectionStore<TestState> = {
          get: async () => ({ kind: "empty" }),
          store: async (state) => ({ ...state, count: state.count + 100 }),
        };
        const { store } = createStoreOver(redis, { store: stamping });

        const persisted = await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);
        const result = await store.get("agg-1", CONTEXT);

        expect(persisted).toEqual({ count: 105, UpdatedAt: 200 });
        expect(result).toEqual({ kind: "folded", state: { count: 105, UpdatedAt: 200 } });
      });
    });
  });

  describe("given no cached entry", () => {
    describe("when the fold reads state", () => {
      /** @scenario a cold cache recovers state from the store, not the event log */
      it("reads the durable store, which confirmation proves authoritative", async () => {
        const redis = createRedis();
        const { store, inner } = createStore(redis);

        const result = await store.get("agg-1", CONTEXT);

        expect(result).toEqual({ kind: "folded", state: { count: 1, UpdatedAt: 100 } });
        expect(inner.calls.get).toEqual(["agg-1"]);
      });
    });
  });

  describe("given a context carrying bypassReadCache", () => {
    describe("when the executor's read-window fallback re-reads", () => {
      it("goes straight to the durable tier without touching Redis", async () => {
        const redis = createRedis();
        const { store, inner } = createStore(redis);
        // A cached entry exists — the bypass must skip it anyway: the retry
        // only happens because the windowed attempt just consulted the cache.
        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);
        redis.get.mockClear();

        const result = await store.get("agg-1", {
          ...CONTEXT,
          bypassReadCache: true,
        });

        expect(redis.get).not.toHaveBeenCalled();
        expect(result).toEqual({ kind: "folded", state: { count: 1, UpdatedAt: 100 } });
        expect(inner.calls.get).toEqual(["agg-1"]);
      });
    });
  });

  describe("given Redis is unreachable", () => {
    describe("when the fold reads state", () => {
      /** @scenario an unreadable fold cache is answered from the durable store, and counted apart from a miss */
      it("falls through to the durable store rather than failing the fold", async () => {
        const before = cacheTotalCount("fallback_error");
        const missesBefore = cacheTotalCount("miss");
        const redis = createRedis();
        redis.get.mockRejectedValueOnce(new Error("connection lost"));
        const { store, inner } = createStore(redis);

        const result = await store.get("agg-1", CONTEXT);

        expect(result).toEqual({ kind: "folded", state: { count: 1, UpdatedAt: 100 } });
        expect(inner.calls.get).toEqual(["agg-1"]);
        // Counted as its own outcome, never as an ordinary miss. A miss means
        // the last write is at least a TTL old and has therefore settled
        // across the replicas, which is what makes the durable read
        // authoritative. A failed read means nothing of the kind, so the two
        // must stay tellable apart from the outside.
        expect(cacheTotalCount("fallback_error")).toBe(before + 1);
        expect(cacheTotalCount("miss")).toBe(missesBefore);
      });
    });
  });

  describe("when the fold stores state", () => {
    /** @scenario "A ClickHouse fold evolves the latest cached state" */
    it("writes the durable store before caching", async () => {
      const redis = createRedis();
      const { store, inner } = createStore(redis);

      await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);

      expect(inner.calls.store).toEqual([{ count: 5, UpdatedAt: 200 }]);
      expect(redis.values.has(CACHE_KEY)).toBe(true);
    });

    it("caches under the configured TTL", async () => {
      const redis = createRedis();
      const { store } = createStore(redis);

      await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);

      expect(redis.values.get(CACHE_KEY)?.ttlSeconds).toBe(3_600);
    });

    it("records the state version so confirmation has something to compare", async () => {
      const redis = createRedis();
      const { store } = createStore(redis);

      await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);

      const entry = JSON.parse(redis.values.get(CACHE_KEY)!.value);
      expect(entry.u).toBe(200);
    });
  });

  describe("given the durable write succeeded but caching fails", () => {
    describe("when the fold stores state", () => {
      it("does not fail the fold, because the state is already durable", async () => {
        const redis = createRedis();
        redis.set.mockRejectedValueOnce(new Error("OOM"));
        const { store, inner } = createStore(redis);

        await expect(store.store({ count: 5, UpdatedAt: 200 }, CONTEXT)).resolves.toEqual({
          count: 5,
          UpdatedAt: 200,
        });
        expect(inner.calls.store).toHaveLength(1);
      });
    });

    describe("when that aggregate is read back", () => {
      // The rejected write leaves no entry, so the read that follows cannot
      // tell itself apart from an expiry, which is the whole point of counting
      // it on the write instead. Both halves are asserted: the write error is
      // counted, and the read still reports the plain miss it genuinely saw.
      /** @scenario a rejected fold cache write is counted where it happens, not where it shows */
      it("counts the rejected write, and reports the read as a plain miss", async () => {
        const redis = createRedis();
        redis.set.mockRejectedValueOnce(new Error("OOM command not allowed"));
        const { store } = createStore(redis);
        const errorsBefore = redisErrorCount("set");
        const missesBefore = cacheTotalCount("miss");
        const fallbacksBefore = cacheTotalCount("fallback_error");

        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);
        await store.get("agg-1", CONTEXT);

        expect(redisErrorCount("set")).toBe(errorsBefore + 1);
        expect(cacheTotalCount("miss")).toBe(missesBefore + 1);
        expect(cacheTotalCount("fallback_error")).toBe(fallbacksBefore);
      });
    });
  });

  describe("given an older state is cached and the newer one's cache write is rejected", () => {
    const OLDER = { count: 1, UpdatedAt: 100 };
    const NEWER = { count: 2, UpdatedAt: 200 };
    const LATER = { count: 3, UpdatedAt: 300 };

    async function storeNewerOver(redis: ReturnType<typeof createRedis>) {
      const { store } = createStoreOver(redis, createInnerStore(NEWER));
      await store.store(OLDER, CONTEXT);
      redis.set.mockRejectedValueOnce(new Error("OOM"));
      await store.store(NEWER, CONTEXT);
      const readOutside = () =>
        findCachedFoldState<TestState>({
          redis: redis as never,
          keyPrefix: "test_table",
          tenantId: String(TENANT),
          aggregateId: "agg-1",
        });
      return { store, readOutside };
    }

    /** @scenario a reader outside the fold is not given a state older than the row */
    it("answers a reader outside the fold as not cached, and leaves the fold its entry", async () => {
      const redis = createRedis();
      const { store, readOutside } = await storeNewerOver(redis);

      await expect(readOutside()).resolves.toEqual([]);
      await expect(store.get("agg-1", CONTEXT)).resolves.toEqual({ kind: "folded", state: OLDER });
      expect(redis.del).not.toHaveBeenCalled();
    });

    /** @scenario a reader outside the fold is not given a state older than the row */
    it("answers that reader from the cache again once a later state is cached", async () => {
      const { store, readOutside } = await storeNewerOver(createRedis());

      await store.store(LATER, CONTEXT);

      await expect(readOutside()).resolves.toEqual([LATER]);
    });

    /** @scenario a reader outside the fold is not given a state older than the row */
    it("answers that reader from the cache again once a replay cached its row", async () => {
      const { store, readOutside } = await storeNewerOver(createRedis());

      await store.replayTier().store(LATER, CONTEXT);

      await expect(readOutside()).resolves.toEqual([LATER]);
    });
  });

  // Since ADR-066 the executor (`FoldProjectionExecutor.appliedIdsForCommit`)
  // decides the applied-event-id set at commit — union on a retry, reset on a
  // fresh delivery — and stamps it on the context. This tier is a dumb
  // read/write cache: it persists that set verbatim and no longer re-reads the
  // cache to re-merge, so a store issues no Redis GET.
  describe("given the context carries an applied-event-id set", () => {
    describe("when the state is stored", () => {
      it("persists the set verbatim so a redelivery can be recognised", async () => {
        const redis = createRedis();
        const { store } = createStore(redis);

        await store.store(
          { count: 5, UpdatedAt: 200 },
          { ...CONTEXT, appliedEventIds: ["e1", "e2"] },
        );

        const cached = await store.getWithApplied("agg-1", CONTEXT);
        expect(cached?.appliedEventIds).toEqual(["e1", "e2"]);
      });

      it("does not re-read the cache to re-merge, even on a retry", async () => {
        const redis = createRedis();
        const { store } = createStore(redis);

        // The executor has already merged the retry's set into the context; the
        // wrapper must persist it as given and issue no GET of its own (the
        // redundant read-back ADR-066 removed).
        await store.store(
          { count: 6, UpdatedAt: 201 },
          { ...CONTEXT, appliedEventIds: ["e1", "e2"], deliveryAttempt: 2 },
        );

        expect(redis.get).not.toHaveBeenCalled();
        expect(redis.set).toHaveBeenCalledTimes(1);

        const cached = await store.getWithApplied("agg-1", CONTEXT);
        expect(cached?.appliedEventIds).toEqual(["e1", "e2"]);
      });

      it("records an empty set when the context carries none", async () => {
        const redis = createRedis();
        const { store } = createStore(redis);

        // The replay path stores without stamping a set; absent is persisted as
        // empty, matching that path's prior result.
        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);

        const cached = await store.getWithApplied("agg-1", CONTEXT);
        expect(cached?.appliedEventIds).toEqual([]);
      });
    });
  });

  describe("given an entry written before durability gating", () => {
    describe("when the fold reads state", () => {
      it("still returns the state, carrying no applied events", async () => {
        const redis = createRedis();
        const { store } = createStore(redis);
        redis.values.set(CACHE_KEY, {
          value: JSON.stringify({ count: 9, UpdatedAt: 300 }),
          ttlSeconds: 300,
        });

        const cached = await store.getWithApplied("agg-1", CONTEXT);

        expect(cached?.state).toEqual({ count: 9, UpdatedAt: 300 });
        expect(cached?.appliedEventIds).toEqual([]);
      });
    });
  });

  describe("given a retry whose applied-set is gone", () => {
    let before: number;
    let store: RedisCachedFoldStore<TestState>;

    beforeEach(async () => {
      before = dedupUnavailableCount("cache_miss");
      const redis = createRedis();
      ({ store } = createStore(redis));
    });

    it("counts it, because the batch is about to be re-applied on top of itself", async () => {
      // The dangerous case is invisible in the existing signals: a miss on a
      // retry and a miss on a fresh delivery are the same observation, and the
      // duplicate-skipped counter staying flat reads as good news whether dedup
      // was idle or blind.

      const result = await store.getWithApplied("agg-1", {
        ...CONTEXT,
        deliveryAttempt: 3,
      });

      expect(result.appliedEventIds).toEqual([]);
      expect(dedupUnavailableCount("cache_miss")).toBe(before + 1);
    });

    it("does not count a fresh delivery, where a miss is unremarkable", async () => {
      await store.getWithApplied("agg-1", { ...CONTEXT, deliveryAttempt: 1 });

      expect(dedupUnavailableCount("cache_miss")).toBe(before);
    });
  });

  describe("given an inner store that persists the applied-set durably", () => {
    describe("when a retry misses the cache and the durable set has ids", () => {
      /** @scenario a redelivered batch after a committed write does not double-count */
      it("returns the durable set and does not count dedup unavailable", async () => {
        const before = dedupUnavailableCount("cache_miss");

        const redis = createRedis();
        const inner = createDurableInnerStore({
          appliedEventIds: ["e1", "e2"],
        });
        const { store } = createStoreOver(redis, inner);

        const result = await store.getWithApplied("agg-1", {
          ...CONTEXT,
          deliveryAttempt: 2,
        });

        // The durable row answered the redelivery, so dedup was available.
        expect(result.state).toEqual({ count: 1, UpdatedAt: 100 });
        expect(result.appliedEventIds).toEqual(["e1", "e2"]);
        expect(inner.calls.getWithApplied).toEqual(["agg-1"]);
        expect(dedupUnavailableCount("cache_miss")).toBe(before);
      });
    });

    describe("when a retry misses the cache and the durable set is empty", () => {
      it("still counts dedup unavailable, preserving the blind-reapply signal", async () => {
        const before = dedupUnavailableCount("cache_miss");

        const redis = createRedis();
        const inner = createDurableInnerStore({ appliedEventIds: [] });
        const { store } = createStoreOver(redis, inner);

        const result = await store.getWithApplied("agg-1", {
          ...CONTEXT,
          deliveryAttempt: 2,
        });

        expect(result.appliedEventIds).toEqual([]);
        expect(dedupUnavailableCount("cache_miss")).toBe(before + 1);
      });
    });
  });

  // The TTL is a correctness invariant (ADR-066): a cache miss is authoritative
  // only because the entry has outlived the ClickHouse replication lag, so an
  // injected override must never take it below the floor.
  describe("given a process-injected fold cache TTL", () => {
    async function ttlWrittenBy(ttlSeconds: number | undefined) {
      const redis = createRedis();
      const store = new RedisCachedFoldStore<TestState>(createInnerStore().store, redis as never, {
        keyPrefix: "test_table",
        ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
      });
      await store.store({ count: 1, UpdatedAt: 1 }, CONTEXT);
      return redis.values.get(CACHE_KEY)?.ttlSeconds;
    }

    it("defaults to the replication-lag floor without warning", async () => {
      warnSpy.mockClear();
      expect(await ttlWrittenBy(undefined)).toBe(300);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it("clamps a below-floor override and warns", async () => {
      warnSpy.mockClear();
      expect(await ttlWrittenBy(60)).toBe(300);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it("honours an override above the floor without warning", async () => {
      warnSpy.mockClear();
      expect(await ttlWrittenBy(600)).toBe(600);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe("given a replay writes through the replay tier", () => {
    const REPLAY_CONTEXT: ProjectionStoreContext = { ...CONTEXT, isReplay: true };

    describe("when the aggregate holds a cached entry", () => {
      it("writes the durable store, then caches the rebuilt row so the next read serves it", async () => {
        const redis = createRedis();
        const { store, inner } = createStore(redis);
        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);
        const liveTtl = redis.values.get(CACHE_KEY)?.ttlSeconds;

        await store
          .replayTier()
          .store(
            { count: 9, UpdatedAt: 300 },
            { ...REPLAY_CONTEXT, appliedEventIds: ["e1", "e2"] },
          );

        expect(inner.calls.store).toEqual([
          { count: 5, UpdatedAt: 200 },
          { count: 9, UpdatedAt: 300 },
        ]);
        expect(await store.getWithApplied("agg-1", CONTEXT)).toEqual({
          state: { count: 9, UpdatedAt: 300 },
          appliedEventIds: ["e1", "e2"],
          cacheRead: "hit",
        });
        expect(inner.calls.get).toEqual([]);
        expect(redis.values.get(CACHE_KEY)?.ttlSeconds).toBe(liveTtl);
      });
    });

    describe("when the durable store writes in batches", () => {
      it("caches every written aggregate's row, keyed as the live path keys it", async () => {
        const redis = createRedis();
        const batches: TestState[][] = [];
        const batching: FoldProjectionStore<TestState> = {
          get: async () => ({ kind: "empty" }),
          store: async () => {},
          storeBatch: async (entries) => void batches.push(entries.map(({ state }) => state)),
        };
        const { store } = createStoreOver(redis, { store: batching });
        await store.store({ count: 1, UpdatedAt: 1 }, CONTEXT);
        await store.store({ count: 1, UpdatedAt: 1 }, { ...CONTEXT, key: "custom-key" });

        await store.replayTier().storeBatch?.([
          { state: { count: 2, UpdatedAt: 2 }, context: REPLAY_CONTEXT },
          { state: { count: 3, UpdatedAt: 3 }, context: { ...REPLAY_CONTEXT, key: "custom-key" } },
        ]);

        expect(batches).toEqual([
          [
            { count: 2, UpdatedAt: 2 },
            { count: 3, UpdatedAt: 3 },
          ],
        ]);
        expect((await store.getWithApplied("agg-1", CONTEXT)).state).toEqual({
          count: 2,
          UpdatedAt: 2,
        });
        expect((await store.getWithApplied("custom-key", CONTEXT)).state).toEqual({
          count: 3,
          UpdatedAt: 3,
        });
      });

      it("offers a batch write only where the durable store has one", () => {
        const { store } = createStore(createRedis());

        expect(store.replayTier().storeBatch).toBeUndefined();
      });
    });

    describe("when the writer asks for no copy", () => {
      /** @scenario "An import leaves no copies of what it stored in the cache" */
      it("drops the old entry and keeps no new one", async () => {
        const redis = createRedis();
        const { store, inner } = createStore(redis);
        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);

        await store
          .replayTier()
          .store({ count: 9, UpdatedAt: 300 }, { ...REPLAY_CONTEXT, leavesNoCopy: true });

        expect(inner.calls.store.at(-1)).toEqual({ count: 9, UpdatedAt: 300 });
        expect(redis.values.has(CACHE_KEY)).toBe(false);
      });
    });

    describe("when the cache write fails", () => {
      it("fails the write so the replay retries, after the durable write landed", async () => {
        const redis = createRedis();
        const { store, inner } = createStore(redis);
        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);
        redis.set.mockRejectedValueOnce(new Error("READONLY"));
        const errorsBefore = redisErrorCount("set");

        await expect(
          store.replayTier().store({ count: 9, UpdatedAt: 300 }, REPLAY_CONTEXT),
        ).rejects.toThrow("could not be written after a replay write");

        expect(inner.calls.store.at(-1)).toEqual({ count: 9, UpdatedAt: 300 });
        expect(redisErrorCount("set")).toBe(errorsBefore + 1);
        // The pre-replay entry was dropped first, so a live fold reads the durable row.
        expect(redis.values.has(CACHE_KEY)).toBe(false);
      });
    });

    describe("when the old entry cannot be dropped", () => {
      it("fails before the durable write, leaving the row and entry as they were", async () => {
        const redis = createRedis();
        const { store, inner } = createStore(redis);
        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);
        redis.del.mockRejectedValueOnce(new Error("READONLY"));
        const errorsBefore = redisErrorCount("del");

        await expect(
          store.replayTier().store({ count: 9, UpdatedAt: 300 }, REPLAY_CONTEXT),
        ).rejects.toThrow("could not be dropped");

        expect(inner.calls.store).toEqual([{ count: 5, UpdatedAt: 200 }]);
        expect(redisErrorCount("del")).toBe(errorsBefore + 1);
      });
    });

    describe("when a live fold lands while the durable write is stalled past the lease", () => {
      /** @scenario "A replay whose lease lapsed never starts another write" */
      it("keeps the live fold's cached row, never the replay's older state", async () => {
        const redis = createRedis();
        let liveFoldLands = async () => {};
        const stalling: FoldProjectionStore<TestState> = {
          get: async () => ({ kind: "empty" }),
          store: async (state) => {
            if (state.count === 9) await liveFoldLands();
          },
        };
        const { store } = createStoreOver(redis, { store: stalling });
        liveFoldLands = async () =>
          void (await store.store({ count: 10, UpdatedAt: 400 }, CONTEXT));

        await store.replayTier().store({ count: 9, UpdatedAt: 300 }, REPLAY_CONTEXT);

        expect((await store.getWithApplied("agg-1", CONTEXT)).state).toEqual({
          count: 10,
          UpdatedAt: 400,
        });
      });
    });

    describe("when the durable write fails", () => {
      it("throws with the old entry already dropped", async () => {
        const redis = createRedis();
        const failing: FoldProjectionStore<TestState> = {
          get: async () => ({ kind: "empty" }),
          store: async (state) => {
            if (state.count === 9) throw new Error("clickhouse down");
          },
        };
        const { store } = createStoreOver(redis, { store: failing });
        await store.store({ count: 5, UpdatedAt: 200 }, CONTEXT);

        await expect(
          store.replayTier().store({ count: 9, UpdatedAt: 300 }, REPLAY_CONTEXT),
        ).rejects.toThrow("clickhouse down");

        expect(redis.values.has(CACHE_KEY)).toBe(false);
      });
    });
  });
});
