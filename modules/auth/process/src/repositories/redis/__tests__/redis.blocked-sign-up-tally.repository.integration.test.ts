/**
 * @vitest-environment node
 * A minute's refused sign-ups, counted in Redis so every process shares one tally.
 * @see specs/internal-notices/slack-notices.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BLOCKED_SIGN_UPS_KEPT_PER_MINUTE } from "../../blocked-sign-up-tally.repository.ts";
import { RedisBlockedSignUpTallyRepository } from "../redis.blocked-sign-up-tally.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const blocked = (n: number) => ({
  email: `riley${n}@temp-mail.cc`,
  reason: "Throwaway email domain",
  country: n % 2 === 0 ? "NL" : null,
});

describe.skipIf(!redisUrl)("RedisBlockedSignUpTallyRepository", () => {
  let redis: RedisConnection;
  // A minute far from now and unique to this run, so parallel runs never share a key.
  const minute = 1_000_000_000 + Math.floor(Math.random() * 1_000_000);

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    await redis.del(
      `auth:blocked-sign-ups:${minute}:count`,
      `auth:blocked-sign-ups:${minute}:kept`,
      `auth:blocked-sign-ups:${minute + 1}:count`,
      `auth:blocked-sign-ups:${minute + 1}:kept`,
    );
    await redis.quit();
  });

  /** @scenario "A flood of refused sign-ups posts one card and one summary a minute" */
  it("numbers a minute's refusals and keeps the first few after the opener", async () => {
    const tally = RedisBlockedSignUpTallyRepository.create(redis);
    const total = BLOCKED_SIGN_UPS_KEPT_PER_MINUTE + 5;

    const positions: number[] = [];
    for (let n = 1; n <= total; n++) {
      positions.push(await tally.record({ minute, blocked: blocked(n) }));
    }

    expect(positions).toEqual(Array.from({ length: total }, (_, index) => index + 1));
    const rest = await tally.rest({ minute });
    expect(rest.total).toBe(total - 1);
    expect(rest.blocked).toHaveLength(BLOCKED_SIGN_UPS_KEPT_PER_MINUTE);
    expect(rest.blocked[0]).toEqual(blocked(2));
    expect(await redis.ttl(`auth:blocked-sign-ups:${minute}:count`)).toBeGreaterThan(0);
    expect(await redis.ttl(`auth:blocked-sign-ups:${minute}:kept`)).toBeGreaterThan(0);
  });

  it("starts the next minute over", async () => {
    const tally = RedisBlockedSignUpTallyRepository.create(redis);

    expect(await tally.record({ minute: minute + 1, blocked: blocked(1) })).toBe(1);
    expect(await tally.rest({ minute: minute + 1 })).toEqual({ total: 0, blocked: [] });
  });
});
