/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisOnlineEvaluationEstimateCacheRepository } from "../redis.online-evaluation-estimate-cache.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const KEY = `test-${Date.now()}`;

describe.skipIf(!redisUrl)("the online evaluation estimate cache over Redis", () => {
  let redis: RedisConnection;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    await redis?.del(`evaluation:online_estimate:${KEY}`);
    await redis?.quit();
  });

  /** @scenario "The cache keeps an answer in Redis until it expires" */
  it("finds a saved answer before its expiry and nothing after", async () => {
    const cache = RedisOnlineEvaluationEstimateCacheRepository.create({ redis });
    const value = { count: 1_400, countedAt: "2026-12-13T10:00:00Z", days: 7 };

    await cache.save({ key: KEY, value, ttlSeconds: 1 });
    expect(await cache.find({ key: KEY })).toEqual(value);

    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(await cache.find({ key: KEY })).toBeNull();
  });

  it("finds nothing under a key never saved", async () => {
    const cache = RedisOnlineEvaluationEstimateCacheRepository.create({ redis });
    expect(await cache.find({ key: `${KEY}-missing` })).toBeNull();
  });
});
