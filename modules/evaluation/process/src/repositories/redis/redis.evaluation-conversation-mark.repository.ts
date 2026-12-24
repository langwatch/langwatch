import type { RedisConnection } from "@langwatch/redis-client";

import type { EvaluationConversationMarkRepository } from "../evaluation-conversation-mark.repository.ts";

const KEY_PREFIX = "evaluation:conversation_mark:";

/** One string per key, set only when absent and expiring with Redis' own TTL. */
export class RedisEvaluationConversationMarkRepository implements EvaluationConversationMarkRepository {
  private constructor(private readonly redis: RedisConnection) {}

  static create({
    redis,
  }: Readonly<{ redis: RedisConnection }>): RedisEvaluationConversationMarkRepository {
    return new RedisEvaluationConversationMarkRepository(redis);
  }

  async claim({
    key,
    holder,
    ttlMs,
  }: Readonly<{ key: string; holder: string; ttlMs: number }>): Promise<string> {
    const stored = `${KEY_PREFIX}${key}`;
    if ((await this.redis.set(stored, holder, "PX", ttlMs, "NX")) === "OK") return holder;
    // Gone between the two calls: the claim expired, so this holder takes it again.
    return (await this.redis.get(stored)) ?? this.claim({ key, holder, ttlMs });
  }
}
