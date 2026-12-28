/**
 * The token-bucket script on a real Redis: two pods whose clocks disagree share one bucket.
 * @see modules/instant-eval/specs/classifier.feature
 */

import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisInstantEvalRateLimitRepository } from "../redis.instant-eval-rate-limit.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const BUCKETS = {
  capacity: 100,
  tokensPerSecond: 1_000,
  tenantCapacity: 100,
  tenantTokensPerSecond: 1_000,
};
const WANTED = 10;
/** The script's shared deployment bucket; per-tenant buckets hang off it. */
const GLOBAL_BUCKET_KEY = "langwatch:{instant-evals:classifier-tokens}";

/** Tokens granted over one second of calls every 5 ms, pods alternating, pod A `skewMs` ahead. */
async function grantedInOneSecond({
  repository,
  tenantId,
  skewMs,
  startMs,
}: {
  repository: RedisInstantEvalRateLimitRepository;
  tenantId: string;
  skewMs: number;
  startMs: number;
}): Promise<number> {
  const take = (nowMs: number) =>
    repository.take({ wanted: WANTED, tenantId, nowMs, buckets: BUCKETS });
  while ((await take(startMs)) === 0);
  let granted = 0;
  for (let elapsedMs = 5; elapsedMs <= 1_000; elapsedMs += 5) {
    const isPodA = elapsedMs % 10 === 0;
    const wait = await take(startMs + elapsedMs + (isPodA ? skewMs : 0));
    if (wait === 0) granted += WANTED;
  }
  return granted;
}

describe.skipIf(!redisUrl)("RedisInstantEvalRateLimitRepository on a real Redis", () => {
  let redis: Redis;

  beforeAll(async () => {
    redis = new IORedis(redisUrl ?? "");
    await redis.del(GLOBAL_BUCKET_KEY);
  });

  afterAll(async () => {
    await redis?.quit();
  });

  describe("given two pods whose clocks are twenty milliseconds apart", () => {
    /** @scenario "Pods whose clocks disagree still share one token rate" */
    it("grants one second of refill, as it does for pods whose clocks agree", async () => {
      const repository = RedisInstantEvalRateLimitRepository.create(redis);
      const run = String(process.pid);

      const aligned = await grantedInOneSecond({
        repository,
        tenantId: `clock-aligned-${run}`,
        skewMs: 0,
        startMs: 1_000_000_000,
      });
      const skewed = await grantedInOneSecond({
        repository,
        tenantId: `clock-skewed-${run}`,
        skewMs: 20,
        startMs: 1_000_010_000,
      });

      expect(aligned).toBe(1_000);
      expect(skewed).toBeGreaterThanOrEqual(aligned);
      expect(skewed).toBeLessThanOrEqual(aligned + BUCKETS.capacity);
    });
  });

  describe("given a bucket drained by a pod whose clock is twenty milliseconds ahead", () => {
    /** @scenario "A pod whose clock is behind waits until the bucket can grant it" */
    it("tells the pod behind to wait long enough that asking again is granted", async () => {
      const repository = RedisInstantEvalRateLimitRepository.create(redis);
      await redis.del(GLOBAL_BUCKET_KEY);
      const startMs = 1_000_020_000;
      const take = (nowMs: number) =>
        repository.take({
          wanted: WANTED,
          tenantId: `clock-behind-${process.pid}`,
          nowMs,
          buckets: BUCKETS,
        });
      while ((await take(startMs + 20)) === 0);

      const wait = await take(startMs);

      expect(wait).toBe(30);
      expect(await take(startMs + wait)).toBe(0);
    });
  });
});
