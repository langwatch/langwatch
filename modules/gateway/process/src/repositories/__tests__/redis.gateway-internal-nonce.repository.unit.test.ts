/**
 * A nonce claim never joins the Redis client's offline queue: while the connection is down it
 * fails at once, so the door admits the call and nothing piles up (ADR-224 decision 8).
 */
import type IORedis from "ioredis";
import { describe, expect, it, vi } from "vitest";

import { RedisGatewayInternalNonceRepository } from "../redis/redis.gateway-internal-nonce.repository.ts";

function redisIn(status: string) {
  const set = vi.fn(async () => "OK");
  // wrong-typed input: only `status` and `set` are read by the repository under test
  const redis = { status, set } as unknown as IORedis;

  return { redis, set };
}

describe("RedisGatewayInternalNonceRepository", () => {
  /** @scenario "a nonce store that cannot answer admits the call" */
  it("refuses at once without queueing a command while the connection is not ready", async () => {
    const { redis, set } = redisIn("reconnecting");

    await expect(
      RedisGatewayInternalNonceRepository.create(redis).claimOnce({ nonce: "n1", ttlSeconds: 660 }),
    ).rejects.toThrow("redis connection is not ready");
    expect(set).not.toHaveBeenCalled();
  });

  it("claims with SET NX and the TTL when the connection is ready", async () => {
    const { redis, set } = redisIn("ready");

    await expect(
      RedisGatewayInternalNonceRepository.create(redis).claimOnce({ nonce: "n1", ttlSeconds: 660 }),
    ).resolves.toBe(true);
    expect(set).toHaveBeenCalledWith("gateway_internal_nonce:n1", "1", "EX", 660, "NX");
  });
});
