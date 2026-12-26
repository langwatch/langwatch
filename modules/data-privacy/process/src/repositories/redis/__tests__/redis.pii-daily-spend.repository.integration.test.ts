/**
 * @vitest-environment node
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryPiiDailySpendRepository } from "../../memory/memory.pii-daily-spend.repository.ts";
import type { PiiDailySpendRepository } from "../../pii-daily-spend.repository.ts";
import { RedisPiiDailySpendRepository } from "../redis.pii-daily-spend.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const RUN = `test-${Date.now()}`;
const PREFIX = "data-privacy:pii-daily-spend:";
const LIMIT = 900;

describe.skipIf(!redisUrl)("the PII model's daily spend over Redis", () => {
  let redis: RedisConnection;
  let other: RedisConnection;

  beforeAll(async () => {
    const connect = () =>
      new RedisConnectionService().connect({
        url: redisUrl,
        clusterEndpoints: undefined,
        dbIndex: undefined,
      })!;
    redis = connect();
    other = connect();
    await Promise.all([redis.ping(), other.ping()]);
  });

  afterAll(async () => {
    const keys = await redis?.keys(`${PREFIX}${RUN}*`);
    if (keys && keys.length > 0) await redis.del(...keys);
    await Promise.all([redis?.quit(), other?.quit()]);
  });

  describe("when two processes reserve at the same time", () => {
    /** @scenario "Two processes never reserve past the daily limit" */
    it("reserves only what the limit holds, and expires", async () => {
      const day = { organizationId: `${RUN}-race`, day: "2026-12-22" };
      const processes = [redis, other].map((connection) =>
        RedisPiiDailySpendRepository.create({ redis: connection }),
      );
      const taken = await Promise.all(
        Array.from({ length: 40 }, (_, index) =>
          processes[index % 2]!.reserve({ ...day, amountNanoUsd: 100, limitNanoUsd: LIMIT }),
        ),
      );
      const ttl = await redis.pttl(`${PREFIX}${RUN}-race:2026-12-22`);

      expect(taken.filter(Boolean)).toHaveLength(9);
      expect(ttl).toBeGreaterThan(24 * 60 * 60 * 1000);
    });
  });

  it.each(["redis", "memory"])("settles, never below zero, over %s", async (store) => {
    const repository: PiiDailySpendRepository =
      store === "redis"
        ? RedisPiiDailySpendRepository.create({ redis })
        : MemoryPiiDailySpendRepository.create();
    const day = { organizationId: `${RUN}-settle`, day: "2026-12-22" };
    const reserve = (amountNanoUsd: number) =>
      repository.reserve({ ...day, amountNanoUsd, limitNanoUsd: LIMIT });

    expect(await reserve(LIMIT)).toBe(true);
    expect(await reserve(1)).toBe(false);
    await repository.settle({ ...day, reservedNanoUsd: LIMIT, costNanoUsd: 300 });
    expect(await reserve(601)).toBe(false);
    expect(await reserve(600)).toBe(true);
    await repository.settle({ ...day, reservedNanoUsd: 5_000, costNanoUsd: 0 });
    expect(await reserve(LIMIT)).toBe(true);
    expect(
      await repository.reserve({ ...day, day: "2026-12-23", amountNanoUsd: 1, limitNanoUsd: 1 }),
    ).toBe(true);
  });

  it("rejects while the connection is not ready", async () => {
    const refuse = () => Promise.reject(new Error("a command was sent"));
    const down = RedisPiiDailySpendRepository.create({
      redis: { status: "reconnecting", eval: refuse, evalsha: refuse },
    });

    await expect(
      down.reserve({ organizationId: RUN, day: "2026-12-22", amountNanoUsd: 1, limitNanoUsd: 1 }),
    ).rejects.toThrow("not connected");
  });
});
