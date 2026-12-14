/**
 * @vitest-environment node
 * Refused sign-ups kept in Redis by blockId, so every process finds the same address.
 * @see dev/docs/adr/228-one-sign-up-card-per-person-edited-in-place.md
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { describeBlockedSignUpContract } from "../../__tests__/blocked-sign-up.repository.contract.ts";
import { RedisBlockedSignUpRepository } from "../redis.blocked-sign-up.repository.ts";

const keyOf = (blockId: string) => RedisBlockedSignUpRepository.keyOf(blockId);

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

describe.skipIf(!redisUrl)("RedisBlockedSignUpRepository", () => {
  let redis: RedisConnection;
  const run = Math.random().toString(36).slice(2);
  let next = 0;
  const used: string[] = [];
  const blockId = () => {
    const id = `signupblock_test_${run}_${(next += 1)}`;
    used.push(id);
    return id;
  };

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    if (used.length > 0) await redis.del(...used.map(keyOf));
    await redis.quit();
  });

  describeBlockedSignUpContract({
    create: () => RedisBlockedSignUpRepository.create(redis),
    blockId,
  });

  it("lets a kept address expire within a day", async () => {
    const id = blockId();
    await RedisBlockedSignUpRepository.create(redis).record({
      blockId: id,
      email: "a@temp-mail.cc",
      reason: "challenge_failed",
      door: "email",
      country: null,
      at: 1,
    });

    const ttl = await redis.ttl(keyOf(id));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60);
  });
});
