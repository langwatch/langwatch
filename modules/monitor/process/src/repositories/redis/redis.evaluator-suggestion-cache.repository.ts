import type { RedisConnection } from "@langwatch/redis-client";
import { z } from "zod";

import type { EvaluatorSuggestionCacheRepository } from "../evaluator-suggestion-cache.repository.ts";

const KEY_PREFIX = "monitor:evaluator_suggestions:";

const storedSchema = z.array(z.string());

/** One JSON list per project, expiring with Redis' own TTL. */
export class RedisEvaluatorSuggestionCacheRepository implements EvaluatorSuggestionCacheRepository {
  private constructor(private readonly redis: RedisConnection) {}

  static create({
    redis,
  }: Readonly<{ redis: RedisConnection }>): RedisEvaluatorSuggestionCacheRepository {
    return new RedisEvaluatorSuggestionCacheRepository(redis);
  }

  async find({
    projectId,
  }: Readonly<{ projectId: string }>): Promise<readonly string[] | undefined> {
    const stored = await this.redis.get(`${KEY_PREFIX}${projectId}`);
    return stored === null ? undefined : storedSchema.parse(JSON.parse(stored));
  }

  async save({
    projectId,
    suggestions,
    ttlSeconds,
  }: Readonly<{
    projectId: string;
    suggestions: readonly string[];
    ttlSeconds: number;
  }>): Promise<void> {
    await this.redis.set(
      `${KEY_PREFIX}${projectId}`,
      JSON.stringify(suggestions),
      "EX",
      ttlSeconds,
    );
  }
}
