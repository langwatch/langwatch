import type { RedisConnection } from "@langwatch/redis-client";

import type {
  BugReportRateLimitRepository,
  BugReportRateLimitWindow,
} from "../bug-report.repository.ts";
import { MemoryBugReportRateLimitRepository } from "../memory/memory.bug-report-rate-limit.repository.ts";

/** The counter commands the intake uses; a script over a set per shape counts distinct callers. */
export type CounterConnection = Pick<RedisConnection, "incr" | "expire" | "ttl"> & {
  eval(
    script: string,
    keys: number,
    key: string,
    member: string,
    windowSeconds: number,
  ): Promise<unknown>;
};

/** Adds, opens the window and counts in one call on the key's primary, never a lagging replica. */
export const COUNT_DISTINCT_SCRIPT = `
redis.call("SADD", KEYS[1], ARGV[1])
if redis.call("TTL", KEYS[1]) < 0 then redis.call("EXPIRE", KEYS[1], ARGV[2]) end
return redis.call("SCARD", KEYS[1])
`;

/**
 * The intake's buckets in Redis under main's key, so every process spends one allowance. A
 * failed command counts in this process instead, as main's limiter did (ADR-093), and a count
 * left without an expiry is given one, so no caller stays refused past the window.
 */
export class RedisBugReportRateLimitRepository implements BugReportRateLimitRepository {
  readonly #connection: CounterConnection;
  readonly #fallback: MemoryBugReportRateLimitRepository;

  private constructor(connection: CounterConnection, fallback: MemoryBugReportRateLimitRepository) {
    this.#connection = connection;
    this.#fallback = fallback;
  }

  static create({
    connection,
  }: {
    connection: CounterConnection;
  }): RedisBugReportRateLimitRepository {
    return new RedisBugReportRateLimitRepository(
      connection,
      MemoryBugReportRateLimitRepository.create(),
    );
  }

  async consume(
    window: BugReportRateLimitWindow,
  ): Promise<Readonly<{ allowed: boolean; count: number }>> {
    const redisKey = `langwatch:ratelimit:${window.key}`;
    try {
      const count = await this.#connection.incr(redisKey);
      if ((await this.#connection.ttl(redisKey)) < 0) {
        await this.#connection.expire(redisKey, window.windowSeconds);
      }
      return { allowed: count <= window.max, count };
    } catch {
      return this.#fallback.consume(window);
    }
  }

  /** A failed INCR rejects; a failed expiry keeps the count INCR returned. */
  async consumeShared(
    window: BugReportRateLimitWindow,
  ): Promise<Readonly<{ allowed: boolean; count: number }>> {
    const redisKey = `langwatch:ratelimit:${window.key}`;
    const count = await this.#connection.incr(redisKey);
    try {
      if ((await this.#connection.ttl(redisKey)) < 0) {
        await this.#connection.expire(redisKey, window.windowSeconds);
      }
    } catch {
      // The count is still right; only its window is unset until the next call.
    }
    return { allowed: count <= window.max, count };
  }

  /** A set per key in Redis; a failed script counts in this process instead. */
  async countDistinct(input: {
    key: string;
    member: string;
    windowSeconds: number;
  }): Promise<Readonly<{ distinct: number }>> {
    const redisKey = `langwatch:distinct:${input.key}`;
    try {
      const distinct = await this.#connection.eval(
        COUNT_DISTINCT_SCRIPT,
        1,
        redisKey,
        input.member,
        input.windowSeconds,
      );
      return { distinct: Number(distinct) };
    } catch {
      return this.#fallback.countDistinct(input);
    }
  }
}
