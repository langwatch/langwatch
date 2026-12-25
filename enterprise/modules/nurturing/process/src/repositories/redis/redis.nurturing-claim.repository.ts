// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { RedisConnection } from "@langwatch/redis-client";

import type { NurturingClaimRepository } from "../nurturing-claim.repository.ts";

/** Only the command this repository calls. */
export type NurturingClaimRedis = Pick<RedisConnection, "set" | "del" | "exists">;

/** The keys the process-wide idempotency claim wrote, so a rolling deploy still dedupes. */
const CLAIM_KEY_PREFIX = "member:idempotency:";

/** One SET NX per key, EX unless it never lapses: the first caller in the window wins. */
export class RedisNurturingClaimRepository implements NurturingClaimRepository {
  readonly #redis: NurturingClaimRedis;

  static create({
    redis,
  }: Readonly<{ redis: NurturingClaimRedis }>): RedisNurturingClaimRepository {
    return new RedisNurturingClaimRepository(redis);
  }

  private constructor(redis: NurturingClaimRedis) {
    this.#redis = redis;
  }

  async claim(key: string, ttlSeconds: number | null): Promise<boolean> {
    const redisKey = `${CLAIM_KEY_PREFIX}${key}`;
    const reply =
      ttlSeconds === null
        ? await this.#redis.set(redisKey, "claimed", "NX")
        : await this.#redis.set(redisKey, "claimed", "EX", ttlSeconds, "NX");
    return reply === "OK";
  }

  async confirm(key: string, ttlSeconds: number | null): Promise<void> {
    const redisKey = `${CLAIM_KEY_PREFIX}${key}`;
    if (ttlSeconds === null) await this.#redis.set(redisKey, "claimed", "XX");
    else await this.#redis.set(redisKey, "claimed", "EX", ttlSeconds, "XX");
  }

  async exists(key: string): Promise<boolean> {
    return (await this.#redis.exists(`${CLAIM_KEY_PREFIX}${key}`)) > 0;
  }

  async release(key: string): Promise<void> {
    await this.#redis.del(`${CLAIM_KEY_PREFIX}${key}`);
  }
}
