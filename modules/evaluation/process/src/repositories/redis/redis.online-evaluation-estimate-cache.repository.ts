import type { RedisConnection } from "@langwatch/redis-client";

import type { OnlineEvaluationEstimateCacheRepository } from "../online-evaluation-estimate-cache.repository.ts";

const KEY_PREFIX = "evaluation:online_estimate:";

/** One JSON string per key, expiring with Redis' own TTL. */
export class RedisOnlineEvaluationEstimateCacheRepository implements OnlineEvaluationEstimateCacheRepository {
  private constructor(private readonly redis: RedisConnection) {}

  static create({
    redis,
  }: Readonly<{ redis: RedisConnection }>): RedisOnlineEvaluationEstimateCacheRepository {
    return new RedisOnlineEvaluationEstimateCacheRepository(redis);
  }

  async find({ key }: Readonly<{ key: string }>): Promise<unknown> {
    const stored = await this.redis.get(`${KEY_PREFIX}${key}`);
    if (stored === null) return null;
    try {
      return JSON.parse(stored) as unknown;
    } catch {
      return null;
    }
  }

  async save({
    key,
    value,
    ttlSeconds,
  }: Readonly<{ key: string; value: unknown; ttlSeconds: number }>): Promise<void> {
    await this.redis.set(`${KEY_PREFIX}${key}`, JSON.stringify(value), "EX", ttlSeconds);
  }
}
