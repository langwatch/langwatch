/**
 * @vitest-environment node
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisEvaluatorSuggestionCacheRepository } from "../redis.evaluator-suggestion-cache.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const projectId = `test-${Date.now()}`;
const REDIS_KEY = `monitor:evaluator_suggestions:${projectId}`;

describe.skipIf(!redisUrl)("the suggested evaluators over Redis", () => {
  let redis: RedisConnection;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    await redis?.del(REDIS_KEY);
    await redis?.quit();
  });

  it("keeps a project's suggestions for the expiry it was given, and none for another", async () => {
    const cache = RedisEvaluatorSuggestionCacheRepository.create({ redis });
    expect(await cache.find({ projectId })).toBeUndefined();

    await cache.save({ projectId, suggestions: ["Promised a refund"], ttlSeconds: 60 });

    expect(await cache.find({ projectId })).toEqual(["Promised a refund"]);
    expect(await cache.find({ projectId: `${projectId}-other` })).toBeUndefined();
    const ttl = await redis.ttl(REDIS_KEY);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  });
});
