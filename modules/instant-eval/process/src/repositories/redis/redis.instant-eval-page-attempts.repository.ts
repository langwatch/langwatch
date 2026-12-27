/**
 * A run's failed page attempts as one Redis hash, a field per page, so whichever pod judges the
 * page next reads what is left. Every read renews it, so it outlives the run, then expires.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type {
  InstantEvalPageAttempts,
  InstantEvalPageAttemptsRepository,
} from "../instant-eval-page-attempts.repository.ts";

const ATTEMPTS_TTL_SECONDS = 24 * 60 * 60;

/** The Redis calls this needs, structurally. */
export interface InstantEvalPageAttemptsRedis {
  hincrby(key: string, field: string, increment: number): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
}

export class RedisInstantEvalPageAttemptsRepository implements InstantEvalPageAttemptsRepository {
  private constructor(private readonly redis: InstantEvalPageAttemptsRedis) {}

  static create({
    redis,
  }: {
    redis: InstantEvalPageAttemptsRedis;
  }): RedisInstantEvalPageAttemptsRepository {
    return new RedisInstantEvalPageAttemptsRepository(redis);
  }

  async add({
    runId,
    page,
    usedNanoUsd,
  }: { runId: string } & InstantEvalPageAttempts): Promise<void> {
    const key = attemptsKey(runId);
    await this.redis.hincrby(key, String(page), Math.ceil(usedNanoUsd));
    await this.redis.expire(key, ATTEMPTS_TTL_SECONDS);
  }

  async findByRun({ runId }: { runId: string }): Promise<InstantEvalPageAttempts[]> {
    const key = attemptsKey(runId);
    const pages = await this.redis.hgetall(key);
    if (Object.keys(pages).length > 0) await this.redis.expire(key, ATTEMPTS_TTL_SECONDS);
    return Object.entries(pages).map(([page, used]) => ({
      page: Number(page),
      usedNanoUsd: Number(used),
    }));
  }
}

function attemptsKey(runId: string): string {
  return `instant_eval:page_attempts:${runId}`;
}
