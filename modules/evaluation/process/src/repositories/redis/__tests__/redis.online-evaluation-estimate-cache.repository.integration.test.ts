/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { RedisOnlineEvaluationEstimateCacheRepository } from "../redis.online-evaluation-estimate-cache.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const KEY = `test-${Date.now()}`;
const REDIS_KEY = `evaluation:online_estimate:${KEY}`;
const VALUE = { count: 1_400, countedAt: "2026-12-13T10:00:00Z", days: 7 };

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
    await redis?.del(REDIS_KEY, `${REDIS_KEY}-lapses`);
    await redis?.quit();
  });

  /** @scenario "The cache keeps an answer in Redis until it expires" */
  it("finds a saved answer, kept for the expiry it was given", async () => {
    const cache = RedisOnlineEvaluationEstimateCacheRepository.create({ redis });

    await cache.save({ key: KEY, value: VALUE, ttlSeconds: 60 });

    expect(await cache.find({ key: KEY })).toEqual(VALUE);
    const ttl = await redis.ttl(REDIS_KEY);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  });

  /** @scenario "The cache keeps an answer in Redis until it expires" */
  it("finds nothing once the expiry has passed", async () => {
    const cache = RedisOnlineEvaluationEstimateCacheRepository.create({ redis });
    const key = `${KEY}-lapses`;

    await cache.save({ key, value: VALUE, ttlSeconds: 1 });

    await vi.waitFor(async () => expect(await cache.find({ key })).toBeNull(), {
      timeout: 10_000,
      interval: 50,
    });
  }, 15_000);

  it("finds nothing under a key never saved", async () => {
    const cache = RedisOnlineEvaluationEstimateCacheRepository.create({ redis });
    expect(await cache.find({ key: `${KEY}-missing` })).toBeNull();
  });
});
