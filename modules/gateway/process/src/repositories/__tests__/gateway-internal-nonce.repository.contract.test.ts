/**
 * @vitest-environment node
 * A nonce is claimed once, alike on the memory twin and on Redis SET NX EX; a Redis connection
 * that is not ready refuses at once rather than queueing (ADR-224 decision 8).
 */
import {
  memoryRedisDouble,
  memoryRedisStore,
  redisDouble,
} from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import type { GatewayInternalNonceRepository } from "../gateway-internal-nonce.repository.ts";
import { MemoryGatewayInternalNonceRepository } from "../memory/memory.gateway.repositories.ts";
import { RedisGatewayInternalNonceRepository } from "../redis/redis.gateway-internal-nonce.repository.ts";

const TTL_SECONDS = 660;

const backends: readonly { name: string; create: () => GatewayInternalNonceRepository }[] = [
  { name: "memory", create: () => MemoryGatewayInternalNonceRepository.create() },
  {
    name: "redis",
    create: () =>
      RedisGatewayInternalNonceRepository.create(
        memoryRedisDouble({ script: { status: "ready" } }),
      ),
  },
];

describe.each(backends)("GatewayInternalNonceRepository on $name", ({ create }) => {
  /** @scenario "every nonce store claims a nonce once" */
  it("claims a nonce the first time and refuses the same nonce the second time", async () => {
    const nonces = create();

    const first = await nonces.claimOnce({ nonce: "n-1", ttlSeconds: TTL_SECONDS });
    const second = await nonces.claimOnce({ nonce: "n-1", ttlSeconds: TTL_SECONDS });

    expect([first, second]).toEqual([true, false]);
  });

  /** @scenario "every nonce store claims a nonce once" */
  it("claims another nonce after one was used", async () => {
    const nonces = create();
    await nonces.claimOnce({ nonce: "n-1", ttlSeconds: TTL_SECONDS });

    await expect(nonces.claimOnce({ nonce: "n-2", ttlSeconds: TTL_SECONDS })).resolves.toBe(true);
  });
});

describe("RedisGatewayInternalNonceRepository", () => {
  it("keeps the claimed nonce for the TTL it was given", async () => {
    const store = memoryRedisStore();
    const nonces = RedisGatewayInternalNonceRepository.create(
      memoryRedisDouble({ store, script: { status: "ready" } }),
    );

    await nonces.claimOnce({ nonce: "n-1", ttlSeconds: TTL_SECONDS });

    expect(store.expiries.get("gateway_internal_nonce:n-1")).toBe(TTL_SECONDS * 1000);
  });

  /** @scenario "a nonce store that cannot answer admits the call" */
  it("refuses at once, sending no command, while the connection is not ready", async () => {
    // `set` is left unscripted: the double throws "redis.set is not scripted" if it is reached.
    const nonces = RedisGatewayInternalNonceRepository.create(
      redisDouble({ status: "reconnecting" }),
    );

    await expect(nonces.claimOnce({ nonce: "n-1", ttlSeconds: TTL_SECONDS })).rejects.toThrow(
      "redis connection is not ready",
    );
  });
});
