import {
  createTenantId,
  type FoldProjectionStore,
  RedisCachedFoldStore,
} from "@langwatch/eventing";
import type { RedisConnection } from "@langwatch/redis-client";

import type { GatewaySpendFoldCacheRepository } from "../gateway-spend-fold-cache.repository.ts";

/** The keyspace main's pipeline registry cached `gateway_spend` under; every role shares it. */
const GATEWAY_SPEND_FOLD_CACHE_KEY_PREFIX = "gateway_spend";

export class RedisGatewaySpendFoldCacheRepository implements GatewaySpendFoldCacheRepository {
  private constructor(
    private readonly redis: RedisConnection,
    private readonly ttlSeconds: number,
  ) {}

  /** `ttlSeconds` is the module's `foldCacheTtlSeconds` leaf, handed in by its live tier. */
  static create({
    redis,
    ttlSeconds,
  }: Readonly<{
    redis: RedisConnection;
    ttlSeconds: number;
  }>): RedisGatewaySpendFoldCacheRepository {
    return new RedisGatewaySpendFoldCacheRepository(redis, ttlSeconds);
  }

  cached<State>(store: FoldProjectionStore<State>): FoldProjectionStore<State> {
    return new RedisCachedFoldStore(store, this.redis, {
      keyPrefix: GATEWAY_SPEND_FOLD_CACHE_KEY_PREFIX,
      ttlSeconds: this.ttlSeconds,
    });
  }

  /** Deletes through the cache over a store that holds nothing, so both share one key format. */
  async evict({
    tenantId,
    gatewayRequestIds,
  }: {
    tenantId: string;
    gatewayRequestIds: readonly string[];
  }): Promise<void> {
    const entries = new RedisCachedFoldStore<never>(
      {
        get: async () => ({ kind: "empty" }),
        store: async () => {},
        delete: async () => {},
      },
      this.redis,
      { keyPrefix: GATEWAY_SPEND_FOLD_CACHE_KEY_PREFIX, ttlSeconds: this.ttlSeconds },
    );
    const context = { tenantId: createTenantId(tenantId), erasureId: "evicted" };
    for (const aggregateId of gatewayRequestIds) {
      await entries.delete(aggregateId, { ...context, aggregateId });
    }
  }
}
