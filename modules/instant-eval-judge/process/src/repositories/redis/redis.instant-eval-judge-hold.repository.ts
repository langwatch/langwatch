/**
 * The judge calls' holds in Redis, over the keys the runs' holds use: one key per hold with a
 * lifetime, under an index set, in one hash slot per organization, beside the organization's
 * posted total. Index lifetime only grows, so a short hold never cuts a run's day-long hold.
 */

import { randomUUID } from "node:crypto";

import {
  type InstantEvalJudgeHoldOutcome,
  type InstantEvalJudgeHoldRepository,
  type InstantEvalJudgePosted,
  InstantEvalJudgePostedTotalLostError,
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

function postedKey(organizationId: string): string {
  return `${KEY_PREFIX}:${organizationId}}:posted`;
}

/**
 * Sums the live holds under the index, dropping members whose key has lapsed, adds what was posted
 * since ARGV[6] under epoch ARGV[8] when given, and holds the new amount when it fits. Answers
 * `{1, total}` held, `{0, held}` refused, `{-1, held}` when that posted total was lost.
 */
export const INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT = `
local index = KEYS[1]
local posted = KEYS[2]
local prefix = ARGV[1]
local id = ARGV[2]
local amount = tonumber(ARGV[3])
local limit = tonumber(ARGV[4])
local ttl = tonumber(ARGV[5])
local since = ARGV[6]
if ARGV[7] == '1' and redis.call('EXISTS', prefix .. id) == 0 then
  return {0, '0'}
end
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
if since ~= '' then
  local current = redis.call('HMGET', posted, 'epoch', 'total')
  local now = tonumber(current[2] or '0')
  if current[1] ~= ARGV[8] or now < tonumber(since) then
    return {-1, tostring(held)}
  end
  held = held + now - tonumber(since)
end
if held + amount > limit then
  return {0, tostring(held)}
end
redis.call('SET', prefix .. id, tostring(amount), 'EX', ttl)
redis.call('SADD', index, id)
-- A short hold never shortens the index a run's day-long hold stands under; milliseconds, so the
-- index never lapses a moment before the hold it lists.
if redis.call('PTTL', index) < ttl * 1000 then
  redis.call('PEXPIRE', index, ttl * 1000)
end
return {1, tostring(held + amount)}
`;

/** Drops one hold and its index member together. */
export const INSTANT_EVAL_JUDGE_HOLD_RELEASE_SCRIPT = `
redis.call('DEL', ARGV[1] .. ARGV[2])
redis.call('SREM', KEYS[1], ARGV[2])
return 1
`;

/**
 * Adds a landed spend row to the posted total and drops the hold that stood for it, at once. The
 * total never expires; one the store lost comes back with no epoch, so no earlier reading counts.
 */
export const INSTANT_EVAL_JUDGE_HOLD_POST_SCRIPT = `
redis.call('HINCRBY', KEYS[2], 'total', ARGV[3])
if ARGV[2] ~= '' then
  redis.call('DEL', ARGV[1] .. ARGV[2])
  redis.call('SREM', KEYS[1], ARGV[2])
end
return 1
`;

/** The posted total under its epoch, minting ARGV[1] as the epoch when the store holds none. */
export const INSTANT_EVAL_JUDGE_HOLD_POSTED_SCRIPT = `
redis.call('HSETNX', KEYS[1], 'epoch', ARGV[1])
local current = redis.call('HMGET', KEYS[1], 'epoch', 'total')
return {current[1], current[2] or '0'}
`;

export class RedisInstantEvalJudgeHoldRepository implements InstantEvalJudgeHoldRepository {
  private constructor(
    private readonly redis: InstantEvalJudgeHoldRedis,
    private readonly mintEpoch: () => string,
  ) {}

  static create({
    redis,
    mintEpoch = randomUUID,
  }: {
    redis: InstantEvalJudgeHoldRedis;
    mintEpoch?: () => string;
  }): RedisInstantEvalJudgeHoldRepository {
    return new RedisInstantEvalJudgeHoldRepository(redis, mintEpoch);
  }

  async reserve({
    organizationId,
    holdId,
    nanoUsd,
    limitNanoUsd,
    ttlMs,
    postedSince,
    isHeldOnly = false,
  }: {
    organizationId: string;
    holdId: string;
    nanoUsd: number;
    limitNanoUsd: number;
    ttlMs: number;
    postedSince?: InstantEvalJudgePosted | undefined;
    isHeldOnly?: boolean | undefined;
  }): Promise<InstantEvalJudgeHoldOutcome> {
    const reply = await this.redis.eval(
      INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT,
      2,
      indexKey(organizationId),
      postedKey(organizationId),
      holdKeyPrefix(organizationId),
      holdId,
      String(Math.max(0, Math.round(nanoUsd))),
      String(Math.max(0, Math.round(limitNanoUsd))),
      String(Math.max(1, Math.ceil(ttlMs / 1000))),
      postedSince === undefined ? "" : String(Math.max(0, Math.round(postedSince.nanoUsd))),
      isHeldOnly ? "1" : "0",
      postedSince?.epoch ?? "",
    );
    // A reply that is not the script's two numbers holds nothing, so nothing is sent.
    if (!Array.isArray(reply) || reply.length < 2) return { isReserved: false, heldNanoUsd: 0 };
    if (Number(reply[0]) === -1) throw new InstantEvalJudgePostedTotalLostError();
    const isReserved = Number(reply[0]) === 1;
    const total = Number(reply[1]);
    // Held, the script answers the total with this hold; refused, the others' holds alone.
    return { isReserved, heldNanoUsd: isReserved ? total - Math.round(nanoUsd) : total };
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

  async getPosted({ organizationId }: { organizationId: string }): Promise<InstantEvalJudgePosted> {
    const reply = await this.redis.eval(
      INSTANT_EVAL_JUDGE_HOLD_POSTED_SCRIPT,
      1,
      postedKey(organizationId),
      this.mintEpoch(),
    );
    const [epoch, total] = Array.isArray(reply) ? reply : [];
    const nanoUsd = Number(total);
    // An epoch is what lets a later reserve tell a lost total; without one nothing is admitted.
    if (typeof epoch !== "string" || epoch === "" || !Number.isFinite(nanoUsd)) {
      throw new Error("the Instant Evals hold store answered no posted total");
    }
    return { nanoUsd, epoch };
  }

  async post({
    organizationId,
    nanoUsd,
    holdId,
  }: {
    organizationId: string;
    nanoUsd: number;
    holdId?: string | undefined;
  }): Promise<void> {
    await this.redis.eval(
      INSTANT_EVAL_JUDGE_HOLD_POST_SCRIPT,
      2,
      indexKey(organizationId),
      postedKey(organizationId),
      holdKeyPrefix(organizationId),
      holdId ?? "",
      String(Math.max(0, Math.round(nanoUsd))),
    );
  }
}
