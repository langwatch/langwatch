import type { RedisConnection } from "@langwatch/redis-client";
import { nowInstant } from "@langwatch/time";

import { ModelProviderRateLimitRepository } from "../model-provider-rate-limit.repository.ts";

/** Counts and, in the same atomic step, gives a counter with no expiry its window. */
const COUNT_IN_WINDOW_SCRIPT = `
local used = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return used
`;

/**
 * Connection-test counters over the process's Redis, so a window is shared by every replica.
 * Window and ceiling arrive per call (organization and global), under main's own key prefix.
 */
export class RedisModelProviderRateLimitRepository extends ModelProviderRateLimitRepository {
  static create(redis: RedisConnection): RedisModelProviderRateLimitRepository {
    return new RedisModelProviderRateLimitRepository(redis);
  }

  readonly #redis: RedisConnection;

  private constructor(redis: RedisConnection) {
    super();
    this.#redis = redis;
  }

  async consume(input: {
    key: string;
    windowSeconds: number;
    max: number;
  }): Promise<{ allowed: boolean; resetAt: number }> {
    const counter = `model-provider:rate-limit:${input.key}`;
    const now = nowInstant().epochMilliseconds;
    const used = Number(
      await this.#redis.eval(COUNT_IN_WINDOW_SCRIPT, 1, counter, String(input.windowSeconds)),
    );
    if (used <= input.max) {
      return { allowed: true, resetAt: now + input.windowSeconds * 1000 };
    }

    const remaining = await this.#redis.ttl(counter);
    return { allowed: false, resetAt: now + Math.max(remaining, 0) * 1000 };
  }
}
