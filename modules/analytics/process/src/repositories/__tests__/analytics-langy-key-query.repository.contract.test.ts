/**
 * The Langy key query record, stated once and run against both tiers: the memory twin, and the
 * Redis tier over an in-memory Redis.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 */
import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import type { AnalyticsLangyKeyQueryRepository } from "../analytics-langy-key-query.repository.ts";
import { MemoryAnalyticsLangyKeyQueryRepository } from "../memory/memory.analytics-langy-key-query.repository.ts";
import { RedisAnalyticsLangyKeyQueryRepository } from "../redis/redis.analytics-langy-key-query.repository.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function redisTier() {
  const store = memoryRedisStore();
  const redis = memoryRedisDouble({
    store,
    script: {
      // The double has no `hsetnx`; this one keeps Redis's set-if-absent.
      hsetnx: async (key: unknown, field: unknown, value: unknown) => {
        const hash = store.hashes.get(String(key)) ?? new Map<string, string>();
        store.hashes.set(String(key), hash);
        if (hash.has(String(field))) return 0;
        hash.set(String(field), String(value));
        return 1;
      },
    },
  });
  return { store, repository: RedisAnalyticsLangyKeyQueryRepository.create({ redis }) };
}

const tiers: { name: string; build: () => AnalyticsLangyKeyQueryRepository }[] = [
  { name: "memory", build: () => MemoryAnalyticsLangyKeyQueryRepository.create({ now: () => 0 }) },
  { name: "redis", build: () => redisTier().repository },
];

describe.each(tiers)("the $name Langy key query record", ({ build }) => {
  describe("given queries recorded for two keys", () => {
    /** @scenario "The record keeps each key's queries for a day" */
    it("holds each key's own queries, each once however often written", async () => {
      const repository = build();
      const ended = { state: "ok", startedAt: 10, endedAt: 20 } as const;
      await repository.recordStart({ apiKeyId: "key-a", queryId: "q1", startedAt: 10 });
      await repository.recordStart({ apiKeyId: "key-a", queryId: "q1", startedAt: 10 });
      await repository.recordEnd({ apiKeyId: "key-a", queryId: "q1", entry: ended });
      await repository.recordEnd({ apiKeyId: "key-a", queryId: "q1", entry: ended });
      await repository.recordStart({ apiKeyId: "key-a", queryId: "q2", startedAt: 30 });
      await repository.recordStart({ apiKeyId: "key-b", queryId: "q3", startedAt: 40 });
      await repository.recordEnd({
        apiKeyId: "key-b",
        queryId: "q3",
        entry: { state: "failed", startedAt: 40, endedAt: 50 },
      });

      const entries = await repository.entriesOf({ apiKeyIds: ["key-a", "key-b", "key-none"] });

      expect(entries.get("key-a")?.toSorted((a, b) => a.startedAt - b.startedAt)).toEqual([
        ended,
        { state: "started", startedAt: 30 },
      ]);
      expect(entries.get("key-b")).toEqual([{ state: "failed", startedAt: 40, endedAt: 50 }]);
      expect(entries.get("key-none")).toEqual([]);
    });
  });

  describe("given a query already ended", () => {
    /** @scenario "A start that arrives after its end leaves the end standing" */
    it("keeps the end, with its start time, when its start is written late or never", async () => {
      const repository = build();
      const ended = { state: "ok", startedAt: 10, endedAt: 20 } as const;
      await repository.recordEnd({ apiKeyId: "key-a", queryId: "q1", entry: ended });
      expect((await repository.entriesOf({ apiKeyIds: ["key-a"] })).get("key-a")).toEqual([ended]);

      await repository.recordStart({ apiKeyId: "key-a", queryId: "q1", startedAt: 10 });

      expect((await repository.entriesOf({ apiKeyIds: ["key-a"] })).get("key-a")).toEqual([ended]);
    });
  });
});

describe("the memory Langy key query record", () => {
  it("forgets a key a day after its last write", async () => {
    let now = 0;
    const repository = MemoryAnalyticsLangyKeyQueryRepository.create({ now: () => now });
    const ended = { state: "ok", startedAt: 0, endedAt: DAY_MS - 1 } as const;
    await repository.recordStart({ apiKeyId: "key-a", queryId: "q1", startedAt: 0 });
    now = DAY_MS - 1;
    await repository.recordEnd({ apiKeyId: "key-a", queryId: "q1", entry: ended });

    now = 2 * DAY_MS - 2;
    expect((await repository.entriesOf({ apiKeyIds: ["key-a"] })).get("key-a")).toEqual([ended]);
    now = 2 * DAY_MS;
    expect((await repository.entriesOf({ apiKeyIds: ["key-a"] })).get("key-a")).toEqual([]);
  });
});

describe("the Redis Langy key query record", () => {
  it("keeps each key's hash for a day on every write, on a key a cluster keeps together", async () => {
    const { store, repository } = redisTier();
    const key = "analytics:langy-key-queries:{key-a}";

    await repository.recordStart({ apiKeyId: "key-a", queryId: "q1", startedAt: 10 });
    expect(store.expiries.get(key)).toBe(DAY_MS);
    store.expiries.set(key, 10);
    await repository.recordEnd({
      apiKeyId: "key-a",
      queryId: "q1",
      entry: { state: "ok", startedAt: 10, endedAt: 20 },
    });

    expect(store.expiries.get(key)).toBe(DAY_MS);
    expect(JSON.parse(store.hashes.get(key)?.get("q1") ?? "")).toEqual({
      state: "ok",
      startedAt: 10,
      endedAt: 20,
    });
  });

  it("raises a write the store refused inside its transaction", async () => {
    const store = memoryRedisStore();
    const redis = memoryRedisDouble({
      store,
      script: {
        hsetnx: async () => {
          throw new Error("WRONGTYPE");
        },
      },
    });
    const repository = RedisAnalyticsLangyKeyQueryRepository.create({ redis });

    await expect(
      repository.recordStart({ apiKeyId: "key-a", queryId: "q1", startedAt: 10 }),
    ).rejects.toThrow("WRONGTYPE");
  });
});
