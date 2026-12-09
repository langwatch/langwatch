import type IORedis from "ioredis";
import type { Cluster } from "ioredis";

import { GatewayInternalNonceRepository } from "../gateway-internal-nonce.repository.ts";

const NONCE_KEY_PREFIX = "gateway_internal_nonce:";

/**
 * Redis SET NX with a TTL: every app pod shares one record of the nonces already used. A claim
 * fails at once while the connection is down, so it never waits in the client's offline queue.
 */
export class RedisGatewayInternalNonceRepository extends GatewayInternalNonceRepository {
  static create(redis: IORedis | Cluster): RedisGatewayInternalNonceRepository {
    return new RedisGatewayInternalNonceRepository(redis);
  }

  private constructor(private readonly redis: IORedis | Cluster) {
    super();
  }

  async claimOnce({ nonce, ttlSeconds }: { nonce: string; ttlSeconds: number }): Promise<boolean> {
    if (this.redis.status !== "ready") throw new Error("redis connection is not ready");
    const result = await this.redis.set(`${NONCE_KEY_PREFIX}${nonce}`, "1", "EX", ttlSeconds, "NX");

    return result === "OK";
  }
}
