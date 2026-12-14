/**
 * The single calls' holds in Redis, over the keys the runs' holds use: one key per hold with a
 * lifetime, under an index set, in one hash slot per organization. The reserve script is the runs'
 * one, but its index lifetime only grows, so a short hold never cuts a run's day-long hold.
 */

import type {
  InstantEvalJudgeHoldOutcome,
  InstantEvalJudgeHoldRepository,
} from "../instant-eval-judge-hold.repository.ts";

/** The Redis surface this repository uses, structurally. */
export type InstantEvalJudgeHoldRedis = {
  eval(script: string, keyCount: number, ...args: string[]): Promise<unknown>;
};

/** The braces are a Redis Cluster hash tag: every key of one organization shares a slot. */
const KEY_PREFIX = "langwatch:{instant-evals:free-budget";

function indexKey(organizationId: string): string {
  return `${KEY_PREFIX}:${organizationId}}:reservations`;
}

function holdKeyPrefix(organizationId: string): string {
  return `${KEY_PREFIX}:${organizationId}}:reservation:`;
}

/**
 * Sums the live holds under the index, dropping members whose key has lapsed, and holds the new
 * amount when it fits. Answers `{1, total}` when held and `{0, held}` when refused.
 */
export const INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT = `
local index = KEYS[1]
local prefix = ARGV[1]
local id = ARGV[2]
local amount = tonumber(ARGV[3])
local limit = tonumber(ARGV[4])
local ttl = tonumber(ARGV[5])
local held = 0
for _, member in ipairs(redis.call('SMEMBERS', index)) do
  if member ~= id then
    local value = redis.call('GET', prefix .. member)
    if value then
      held = held + tonumber(value)
    else
      redis.call('SREM', index, member)
    end
  end
end
if held + amount > limit then
  return {0, tostring(held)}
end
redis.call('SET', prefix .. id, tostring(amount), 'EX', ttl)
redis.call('SADD', index, id)
-- A short hold never shortens the index a run's day-long hold stands under.
if redis.call('TTL', index) < ttl then
  redis.call('EXPIRE', index, ttl)
end
return {1, tostring(held + amount)}
`;

/** Drops one hold and its index member together. */
export const INSTANT_EVAL_JUDGE_HOLD_RELEASE_SCRIPT = `
redis.call('DEL', ARGV[1] .. ARGV[2])
redis.call('SREM', KEYS[1], ARGV[2])
return 1
`;

export class RedisInstantEvalJudgeHoldRepository implements InstantEvalJudgeHoldRepository {
  private constructor(private readonly redis: InstantEvalJudgeHoldRedis) {}

  static create({
    redis,
  }: {
    redis: InstantEvalJudgeHoldRedis;
  }): RedisInstantEvalJudgeHoldRepository {
    return new RedisInstantEvalJudgeHoldRepository(redis);
  }

  async reserve({
    organizationId,
    holdId,
    nanoUsd,
    limitNanoUsd,
    ttlMs,
  }: {
    organizationId: string;
    holdId: string;
    nanoUsd: number;
    limitNanoUsd: number;
    ttlMs: number;
  }): Promise<InstantEvalJudgeHoldOutcome> {
    const reply = await this.redis.eval(
      INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT,
      1,
      indexKey(organizationId),
      holdKeyPrefix(organizationId),
      holdId,
      String(Math.max(0, Math.round(nanoUsd))),
      String(Math.max(0, Math.round(limitNanoUsd))),
      String(Math.max(1, Math.ceil(ttlMs / 1000))),
    );
    // A reply that is not the script's two numbers holds nothing: the call then runs unrouted.
    return { isReserved: Array.isArray(reply) && Number(reply[0]) === 1 };
  }

  async release({
    organizationId,
    holdId,
  }: {
    organizationId: string;
    holdId: string;
  }): Promise<void> {
    await this.redis.eval(
      INSTANT_EVAL_JUDGE_HOLD_RELEASE_SCRIPT,
      1,
      indexKey(organizationId),
      holdKeyPrefix(organizationId),
      holdId,
    );
  }
}
