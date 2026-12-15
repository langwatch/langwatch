/** @see modules/analytics/specs/analytics-timeseries.feature */
import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import { RedisAnalyticsTraceRemovalHoldRepository } from "../redis.analytics-trace-removal-hold.repository.ts";

function harness() {
  const store = memoryRedisStore();
  const reads: string[][] = [];
  const redis = memoryRedisDouble({
    store,
    script: {
      mget: async (...keys: unknown[]) => {
        reads.push(keys.map(String));
        return keys.map((key) => store.strings.get(String(key)) ?? null);
      },
      set: async (key: unknown, value: unknown, _unit: unknown, ms: unknown) => {
        store.strings.set(String(key), String(value));
        store.expiries.set(String(key), Number(ms));
        return "OK";
      },
    },
  });
  return { store, reads, repository: RedisAnalyticsTraceRemovalHoldRepository.create({ redis }) };
}

describe("RedisAnalyticsTraceRemovalHoldRepository", () => {
  describe("given two of three hundred projects held", () => {
    /** @scenario "A chart over many projects checks their removals in one read" */
    it("answers the held ones from one command, on keys a cluster keeps together", async () => {
      const { reads, repository } = harness();
      const projectIds = Array.from({ length: 300 }, (_, index) => `project-${index}`);
      await repository.hold({ projectIds: ["project-7", "project-299"], ms: 60_000 });

      expect(await repository.findHeld({ projectIds })).toEqual(["project-7", "project-299"]);

      expect(reads).toHaveLength(1);
      const tags = new Set(reads[0]?.map((key) => /\{([^}]+)\}/.exec(key)?.[1]));
      expect([...tags]).toEqual(["trace-removal-hold"]);
    });
  });

  describe("given no projects", () => {
    it("asks Redis nothing", async () => {
      const { reads, repository } = harness();

      expect(await repository.findHeld({ projectIds: [] })).toEqual([]);
      expect(reads).toEqual([]);
    });
  });

  it("keeps a hold only for the time asked", async () => {
    const { store, repository } = harness();

    await repository.hold({ projectIds: ["project-1"], ms: 60_000 });

    expect([...store.expiries.values()]).toEqual([60_000]);
  });
});
