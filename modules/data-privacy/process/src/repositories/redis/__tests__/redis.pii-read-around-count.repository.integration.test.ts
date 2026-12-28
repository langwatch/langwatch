/**
 * @vitest-environment node
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addedCounts, NO_READ_AROUND_COUNTS } from "../../../rules/pii-read-around-counts.rules.ts";
import { MemoryPiiReadAroundCountRepository } from "../../memory/memory.pii-read-around-count.repository.ts";
import { RedisPiiReadAroundCountRepository } from "../redis.pii-read-around-count.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const RUN = `test-${Date.now()}`;
const PREFIX = "data-privacy:pii-read-around-count:";
const COUNTS = {
  wholeCharacters: 9_000,
  windows: 3,
  characters: 120,
  distinctCharacters: 80,
  unsearchedCharacters: 7,
};

describe.skipIf(!redisUrl)("the read-around counts over Redis", () => {
  let redis: RedisConnection;

  beforeAll(async () => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    await redis.ping();
  });

  afterAll(async () => {
    const keys = await redis?.keys(`${PREFIX}${RUN}*`);
    if (keys && keys.length > 0) await redis.del(...keys);
    await redis?.quit();
  });

  /** @scenario "Counts of every process add up and expire" */
  it.each(["redis", "memory"])("adds up per day over %s", async (store) => {
    const repository =
      store === "redis"
        ? RedisPiiReadAroundCountRepository.create({ redis })
        : MemoryPiiReadAroundCountRepository.create();
    const day = { projectId: `${RUN}-sum`, day: "2026-12-22" };
    await Promise.all([1, 2, 3].map(() => repository.add({ ...day, counts: COUNTS })));
    const days = await repository.findDays({
      projectId: day.projectId,
      days: ["2026-12-21", "2026-12-22"],
    });

    const total = [COUNTS, COUNTS, COUNTS].reduce(addedCounts, NO_READ_AROUND_COUNTS);
    expect(days).toEqual([{ day: "2026-12-22", counts: total }]);
  });

  /** @scenario "Counts of every process add up and expire" */
  it("expires after the weeks a config is tried for", async () => {
    const repository = RedisPiiReadAroundCountRepository.create({ redis });
    await repository.add({ projectId: `${RUN}-ttl`, day: "2026-12-22", counts: COUNTS });

    const ttl = await redis.pttl(`${PREFIX}${RUN}-ttl:2026-12-22`);
    expect(ttl).toBeGreaterThan(30 * 24 * 60 * 60 * 1000);
  });

  it("rejects while the connection is not ready", async () => {
    const refuse = () => Promise.reject(new Error("a command was sent"));
    const down = RedisPiiReadAroundCountRepository.create({
      redis: { status: "reconnecting", eval: refuse, evalsha: refuse, hgetall: refuse },
    });

    await expect(down.findDays({ projectId: RUN, days: ["2026-12-22"] })).rejects.toThrow(
      "not connected",
    );
  });
});
