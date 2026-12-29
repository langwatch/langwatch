/**
 * The Langy key query record, stated once and run against both tiers: the memory twin, and the
 * Redis tier over an in-memory Redis.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 */
import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import {
  type AnalyticsLangyKeyQueryRepository,
  LANGY_KEY_QUERY_CAP,
} from "../analytics-langy-key-query.repository.ts";
import { MemoryAnalyticsLangyKeyQueryRepository } from "../memory/memory.analytics-langy-key-query.repository.ts";
import { RedisAnalyticsLangyKeyQueryRepository } from "../redis/redis.analytics-langy-key-query.repository.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function redisTier() {
  const store = memoryRedisStore();
  const redis = memoryRedisDouble({
    store,
    script: {
      // The double runs no Lua; this one does what the record's script does.
      eval: async (_script: unknown, _keys: unknown, key: unknown, ...args: unknown[]) => {
        const [queryId, entry, state, cap, marker, ttlSeconds] = args.map(String) as [
          string,
          string,
          string,
          string,
          string,
          string,
        ];
        const hash = store.hashes.get(String(key)) ?? new Map<string, string>();
        store.hashes.set(String(key), hash);
        const isNew = !hash.has(queryId);
        if (isNew && hash.size >= Number(cap)) hash.set(marker, "1");
        else if (isNew || state !== "started") hash.set(queryId, entry);
        store.expiries.set(String(key), Number(ttlSeconds) * 1_000);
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

async function entriesOfKeyA(repository: AnalyticsLangyKeyQueryRepository) {
  return (await repository.entriesOf({ apiKeyIds: ["key-a"] })).get("key-a")?.entries;
}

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

      expect(entries.get("key-a")?.entries.toSorted((a, b) => a.startedAt - b.startedAt)).toEqual([
        ended,
        { state: "started", startedAt: 30 },
      ]);
      expect(entries.get("key-b")).toEqual({
        entries: [{ state: "failed", startedAt: 40, endedAt: 50 }],
        isCapped: false,
      });
      expect(entries.get("key-none")).toEqual({ entries: [], isCapped: false });
    });
  });

  describe("given a query already ended", () => {
    /** @scenario "A start that arrives after its end leaves the end standing" */
    it("keeps the end, with its start time, when its start is written late or never", async () => {
      const repository = build();
      const ended = { state: "ok", startedAt: 10, endedAt: 20 } as const;
      await repository.recordEnd({ apiKeyId: "key-a", queryId: "q1", entry: ended });
      expect(await entriesOfKeyA(repository)).toEqual([ended]);

      await repository.recordStart({ apiKeyId: "key-a", queryId: "q1", startedAt: 10 });

      expect(await entriesOfKeyA(repository)).toEqual([ended]);
    });
  });

  describe("given a key at its cap", () => {
    /** @scenario "A key's record stops growing at a fixed number of queries and says so" */
    it("still ends a recorded query, leaves a further one out and marks the record", async () => {
      const repository = build();
      const recordOfKeyA = async () =>
        (await repository.entriesOf({ apiKeyIds: ["key-a"] })).get("key-a");
      const ended = { state: "ok", startedAt: 0, endedAt: 1 } as const;
      for (let index = 0; index < LANGY_KEY_QUERY_CAP; index += 1) {
        await repository.recordStart({ apiKeyId: "key-a", queryId: `q${index}`, startedAt: index });
      }
      await repository.recordEnd({ apiKeyId: "key-a", queryId: "q0", entry: ended });
      const full = await recordOfKeyA();
      expect(full?.isCapped).toBe(false);
      expect(full?.entries).toHaveLength(LANGY_KEY_QUERY_CAP);
      expect(full?.entries).toContainEqual(ended);

      await repository.recordStart({ apiKeyId: "key-a", queryId: "extra", startedAt: 9_000 });
      await repository.recordEnd({
        apiKeyId: "key-a",
        queryId: "extra",
        entry: { state: "ok", startedAt: 9_000, endedAt: 9_001 },
      });

      expect(await recordOfKeyA()).toEqual({ entries: full?.entries, isCapped: true });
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
    expect(await entriesOfKeyA(repository)).toEqual([ended]);
    now = 2 * DAY_MS;
    expect(await entriesOfKeyA(repository)).toEqual([]);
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

  it("raises a write the store refused", async () => {
    const redis = memoryRedisDouble({
      script: {
        eval: async () => {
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
