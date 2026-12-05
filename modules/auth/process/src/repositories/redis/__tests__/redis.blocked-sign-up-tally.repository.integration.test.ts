/**
 * @vitest-environment node
 * A minute's refused sign-ups, counted in Redis so every process shares one tally.
 * @see specs/internal-notices/slack-notices.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { describeBlockedSignUpTallyContract } from "../../__tests__/blocked-sign-up-tally.repository.contract.ts";
import { RedisBlockedSignUpTallyRepository } from "../redis.blocked-sign-up-tally.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

describe.skipIf(!redisUrl)("RedisBlockedSignUpTallyRepository", () => {
  let redis: RedisConnection;
  // Minutes far from now and unique to this run, so parallel runs never share a key.
  const first = 1_000_000_000 + Math.floor(Math.random() * 1_000_000) * 10;
  let next = first;
  const used: number[] = [];

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    const keys = used
      .flatMap((minute) => [minute, minute + 1])
      .flatMap((minute) => [
        `auth:blocked-sign-ups:${minute}:count`,
        `auth:blocked-sign-ups:${minute}:kept`,
      ]);
    await redis.del(...keys);
    await redis.quit();
  });

  describeBlockedSignUpTallyContract({
    create: () => RedisBlockedSignUpTallyRepository.create(redis),
    minute: () => {
      next += 2;
      used.push(next);
      return next;
    },
  });

  it("lets a minute's keys expire", async () => {
    const tally = RedisBlockedSignUpTallyRepository.create(redis);
    const minute = (next += 2);
    used.push(minute);
    await tally.record({
      minute,
      blocked: { email: "a@temp-mail.cc", reason: "x", country: null },
    });
    await tally.record({
      minute,
      blocked: { email: "b@temp-mail.cc", reason: "x", country: null },
    });

    expect(await redis.ttl(`auth:blocked-sign-ups:${minute}:count`)).toBeGreaterThan(0);
    expect(await redis.ttl(`auth:blocked-sign-ups:${minute}:kept`)).toBeGreaterThan(0);
  });
});
