import type { RedisConnection } from "@langwatch/redis-client";

import { type KeptPieceAnswer, PiiPieceAnswerRepository } from "../pii-piece-answer.repository.ts";

const KEY_PREFIX = "data-privacy:pii-piece-answer:";

/** Only what the answers call. */
export type PiiPieceAnswerRedis = Pick<RedisConnection, "get" | "set">;

/**
 * The answers every process shares over the deployment's own connection. One command per key,
 * so a cluster spreads them over its slots; every write carries its expiry.
 */
export class RedisPiiPieceAnswerRepository extends PiiPieceAnswerRepository {
  private constructor(private readonly redis: PiiPieceAnswerRedis) {
    super();
  }

  static create({ redis }: { redis: PiiPieceAnswerRedis }): RedisPiiPieceAnswerRepository {
    return new RedisPiiPieceAnswerRepository(redis);
  }

  async findValues({ keys }: { keys: readonly string[] }): Promise<KeptPieceAnswer[]> {
    const values = await Promise.all(keys.map((key) => this.redis.get(`${KEY_PREFIX}${key}`)));
    return keys.flatMap((key, index) => {
      const value = values[index];
      return typeof value === "string" ? [{ key, value }] : [];
    });
  }

  async setValues({
    entries,
    ttlMs,
  }: {
    entries: readonly KeptPieceAnswer[];
    ttlMs: number;
  }): Promise<void> {
    const expiresInMs = Math.max(1, Math.floor(ttlMs));
    await Promise.all(
      entries.map(({ key, value }) =>
        this.redis.set(`${KEY_PREFIX}${key}`, value, "PX", expiresInMs),
      ),
    );
  }
}
