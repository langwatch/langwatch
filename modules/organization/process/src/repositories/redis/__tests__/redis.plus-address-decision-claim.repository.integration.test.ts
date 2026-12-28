/**
 * @vitest-environment node
 * The claimed Ops nonces in Redis, shared by every process: one SET .. NX EX per signed change,
 * kept ten minutes, past the signature's five.
 * @see modules/organization/specs/plus-address-domains.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { describePlusAddressDecisionClaimRepositoryContract } from "../../__tests__/plus-address-decision-claim.repository.contract.ts";
import { RedisPlusAddressDecisionClaimRepository } from "../redis.plus-address-decision-claim.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const namespace = nanoid(8);
const KEY_PREFIX = "organization:plus-address-decision:";

describe.skipIf(!redisUrl)("RedisPlusAddressDecisionClaimRepository", () => {
  let redis: RedisConnection;
  let next = 0;
  const nonce = () => `${namespace}-${(next += 1)}`;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    const keys = await redis?.keys(`${KEY_PREFIX}${namespace}-*`);
    if (keys?.length) await redis.del(...keys);
    await redis?.quit();
  });

  describePlusAddressDecisionClaimRepositoryContract({
    create: () => RedisPlusAddressDecisionClaimRepository.create(redis),
    nonce,
  });

  /** @scenario "A signed change's nonce is claimed once" */
  it("keeps a claimed nonce ten minutes, past the signature's five", async () => {
    const used = nonce();

    await RedisPlusAddressDecisionClaimRepository.create(redis).claim({ nonce: used });

    const ttl = await redis.ttl(`${KEY_PREFIX}${used}`);
    expect(ttl).toBeGreaterThan(9 * 60);
    expect(ttl).toBeLessThanOrEqual(10 * 60);
  });
});
