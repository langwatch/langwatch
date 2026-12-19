import { generate } from "@langwatch/ksuid";
import type { RedisConnection } from "@langwatch/redis-client";

import type {
  DailySpendCharge,
  DailySpendChargeInput,
  DailySpendFactClaim,
  DailySpendHold,
  DailySpendHoldInput,
  DailySpendKey,
  DailySpendSeed,
  EvaluationDailySpendRepository,
} from "../evaluation-daily-spend.repository.ts";

const KEY_PREFIX = "evaluation:daily_spend";
/** Two days, so a day's keys outlive every hold and settle that day. */
const TTL_SECONDS = 2 * 24 * 60 * 60;

/** A seed stages the ids it read in batches this size, then the script marks them counted. */
const SEED_ID_BATCH = 1_000;
const SEED_STAGING_TTL_SECONDS = 10 * 60;

/** The braces are a Redis Cluster hash tag: one monitor's day shares a slot for the scripts. */
function keysOf({ projectId, monitorId, day }: DailySpendKey) {
  const base = `${KEY_PREFIX}:{${projectId}:${monitorId}:${day}}`;
  return {
    totals: `${base}:totals`,
    holds: `${base}:holds`,
    counted: `${base}:counted`,
    unseeded: `${base}:unseeded`,
    staged: (seedId: string) => `${base}:seeding:${seedId}`,
    capped: (claim: string) => `${base}:capped:${claim}`,
  };
}

/**
 * Answers `{-1}` with no counter, `{2}` for a spend id already counted, else drops lapsed holds
 * (`amount:lapsesAt`) and answers `{1, spent, held}` with the new hold, or `{0, ...}` (cap
 * reached by spend alone) or `{3, ...}` (refused by holds in flight).
 */
const HOLD_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return {-1, '0', '0'} end
local spent = tonumber(redis.call('HGET', KEYS[1], 'spent') or '0')
if redis.call('SISMEMBER', KEYS[3], ARGV[6]) == 1 then
  return {2, string.format('%.0f', spent), '0'}
end
local calls = tonumber(redis.call('HGET', KEYS[1], 'calls') or '0')
local now = tonumber(ARGV[3])
local held = 0
local entries = redis.call('HGETALL', KEYS[2])
for i = 1, #entries, 2 do
  local value = entries[i + 1]
  local sep = string.find(value, ':', 1, true)
  local amount = tonumber(string.sub(value, 1, sep - 1))
  local lapsesAt = tonumber(string.sub(value, sep + 1))
  if lapsesAt <= now then
    redis.call('HDEL', KEYS[2], entries[i])
  elseif entries[i] ~= ARGV[1] then
    held = held + amount
  end
end
local charged = tonumber(redis.call('HGET', KEYS[1], 'charged') or '0')
local hold = 0
if calls > 0 then hold = math.max(0, math.floor((spent - charged) / calls)) end
local cap = tonumber(ARGV[2])
if spent >= cap or spent + hold > cap then
  return {0, string.format('%.0f', spent), string.format('%.0f', held)}
end
if spent + held + hold > cap then
  return {3, string.format('%.0f', spent), string.format('%.0f', held)}
end
local lapsesAt = now + tonumber(ARGV[4])
redis.call('HSET', KEYS[2], ARGV[1], string.format('%.0f', hold) .. ':' .. string.format('%.0f', lapsesAt))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[5]))
return {1, string.format('%.0f', spent), string.format('%.0f', held + hold)}
`;

/**
 * A fixed charge (ADR-264): `{-1}` with no counter, `{2, spent}` for a spend id already counted,
 * `{0, spent}` when spent plus live holds plus the charge passes the cap, else `{1, spent}` with
 * the charge added to `spent` and to `charged`, which the hold's mean leaves out.
 */
const CHARGE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return {-1, '0'} end
local spent = tonumber(redis.call('HGET', KEYS[1], 'spent') or '0')
if redis.call('SISMEMBER', KEYS[3], ARGV[1]) == 1 then
  return {2, string.format('%.0f', spent)}
end
local now = tonumber(ARGV[4])
local held = 0
local entries = redis.call('HGETALL', KEYS[2])
for i = 1, #entries, 2 do
  local value = entries[i + 1]
  local sep = string.find(value, ':', 1, true)
  local amount = tonumber(string.sub(value, 1, sep - 1))
  local lapsesAt = tonumber(string.sub(value, sep + 1))
  if lapsesAt <= now then
    redis.call('HDEL', KEYS[2], entries[i])
  else
    held = held + amount
  end
end
local charge = tonumber(ARGV[2])
if spent + held + charge > tonumber(ARGV[3]) then
  return {0, string.format('%.0f', spent)}
end
redis.call('SADD', KEYS[3], ARGV[1])
redis.call('EXPIRE', KEYS[3], tonumber(ARGV[5]))
redis.call('HINCRBY', KEYS[1], 'spent', ARGV[2])
redis.call('HINCRBY', KEYS[1], 'charged', ARGV[2])
return {1, string.format('%.0f', spent + charge)}
`;

/** Drops the hold; adds the cost once per spend id, or keeps it for the seed with no counter. */
const SETTLE_SCRIPT = `
redis.call('HDEL', KEYS[2], ARGV[1])
if tonumber(ARGV[3]) <= 0 then return 0 end
if redis.call('EXISTS', KEYS[1]) == 0 then
  redis.call('HSET', KEYS[4], ARGV[2], ARGV[3])
  redis.call('EXPIRE', KEYS[4], tonumber(ARGV[4]))
  return 0
end
if redis.call('SADD', KEYS[3], ARGV[2]) == 0 then return 0 end
redis.call('EXPIRE', KEYS[3], tonumber(ARGV[4]))
redis.call('HINCRBY', KEYS[1], 'spent', ARGV[3])
redis.call('HINCRBY', KEYS[1], 'calls', 1)
return 1
`;

/** Gives back the caller's own pending claim only: a confirmed or another owner's one stays. */
const RELEASE_CLAIM_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

/** Adds one batch of a seed's ids to its staging set and keeps the set from outliving the seed. */
const STAGE_SCRIPT = `
redis.call('SADD', KEYS[1], unpack(ARGV, 2))
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
return 1
`;

/**
 * Starts the counter only where none exists, so two seeds never add up. A staging set missing
 * ids (it lapsed) answers `-1` and writes nothing, so the next hold seeds again.
 */
const SEED_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  redis.call('DEL', KEYS[4])
  return 0
end
if redis.call('SCARD', KEYS[4]) ~= tonumber(ARGV[4]) then
  redis.call('DEL', KEYS[4])
  return -1
end
local spent = tonumber(ARGV[1])
local calls = tonumber(ARGV[2])
if redis.call('EXISTS', KEYS[4]) == 1 then
  redis.call('SUNIONSTORE', KEYS[2], KEYS[2], KEYS[4])
  redis.call('DEL', KEYS[4])
end
local waiting = redis.call('HGETALL', KEYS[3])
for i = 1, #waiting, 2 do
  if redis.call('SADD', KEYS[2], waiting[i]) == 1 then
    spent = spent + tonumber(waiting[i + 1])
    calls = calls + 1
  end
end
redis.call('DEL', KEYS[3])
redis.call('HSET', KEYS[1], 'spent', string.format('%.0f', spent), 'calls', calls)
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
return 1
`;

function readHold(reply: unknown): DailySpendHold {
  if (!Array.isArray(reply) || reply.length < 3) return { kind: "unseeded" };
  const [granted, spent, held] = reply.map((value) => Number(value));
  if (granted === -1) return { kind: "unseeded" };
  const amounts = { spentNanoUsd: spent ?? 0, heldNanoUsd: held ?? 0 };
  if (granted === 1 || granted === 2) return { kind: "held", ...amounts };
  return { kind: "refused", ...amounts, exhausted: granted === 0 };
}

function readCharge(reply: unknown): DailySpendCharge {
  if (!Array.isArray(reply) || reply.length < 2) return { kind: "unseeded" };
  const [code, spent] = reply.map((value) => Number(value));
  const spentNanoUsd = spent ?? 0;
  if (code === 1) return { kind: "charged", spentNanoUsd };
  if (code === 2) return { kind: "counted", spentNanoUsd };
  if (code === 0) return { kind: "refused", spentNanoUsd };
  return { kind: "unseeded" };
}

/** Per monitor and UTC day: a totals hash, a holds hash, the counted cost ids and fact claims. */
export class RedisEvaluationDailySpendRepository implements EvaluationDailySpendRepository {
  private constructor(private readonly redis: RedisConnection) {}

  static create({
    redis,
  }: Readonly<{ redis: RedisConnection }>): RedisEvaluationDailySpendRepository {
    return new RedisEvaluationDailySpendRepository(redis);
  }

  async hold(input: DailySpendHoldInput): Promise<DailySpendHold> {
    const keys = keysOf(input);
    const reply = await this.redis.eval(
      HOLD_SCRIPT,
      3,
      keys.totals,
      keys.holds,
      keys.counted,
      input.holdId,
      String(Math.round(input.capNanoUsd)),
      String(Math.round(input.now)),
      String(Math.round(input.holdTtlMs)),
      String(TTL_SECONDS),
      input.spendId,
    );
    return readHold(reply);
  }

  async charge(input: DailySpendChargeInput): Promise<DailySpendCharge> {
    const keys = keysOf(input);
    const reply = await this.redis.eval(
      CHARGE_SCRIPT,
      3,
      keys.totals,
      keys.holds,
      keys.counted,
      input.spendId,
      String(Math.max(0, Math.round(input.nanoUsd))),
      String(Math.round(input.capNanoUsd)),
      String(Math.round(input.now)),
      String(TTL_SECONDS),
    );
    return readCharge(reply);
  }

  async seed(input: DailySpendSeed): Promise<void> {
    const keys = keysOf(input);
    const staged = keys.staged(generate("evaluation").toString());
    const spendIds = [...new Set(input.spendIds ?? [])];
    for (let at = 0; at < spendIds.length; at += SEED_ID_BATCH) {
      const batch = spendIds.slice(at, at + SEED_ID_BATCH);
      await this.redis.eval(STAGE_SCRIPT, 1, staged, String(SEED_STAGING_TTL_SECONDS), ...batch);
    }
    const reply = await this.redis.eval(
      SEED_SCRIPT,
      4,
      keys.totals,
      keys.counted,
      keys.unseeded,
      staged,
      String(Math.max(0, Math.round(input.spentNanoUsd))),
      String(Math.max(0, Math.round(input.calls))),
      String(TTL_SECONDS),
      String(spendIds.length),
    );
    if (Number(reply) === -1) throw new Error("The daily cap seed lost staged ids before it ran");
  }

  async settle(
    input: DailySpendKey & { holdId: string; spendId: string; nanoUsd: number },
  ): Promise<void> {
    const keys = keysOf(input);
    await this.redis.eval(
      SETTLE_SCRIPT,
      4,
      keys.totals,
      keys.holds,
      keys.counted,
      keys.unseeded,
      input.holdId,
      input.spendId,
      String(Math.max(0, Math.round(input.nanoUsd))),
      String(TTL_SECONDS),
    );
  }

  async release(input: DailySpendKey & { holdId: string }): Promise<void> {
    await this.redis.hdel(keysOf(input).holds, input.holdId);
  }

  async claimCappedFact(
    input: DailySpendFactClaim & { now: number; pendingTtlMs: number },
  ): Promise<boolean> {
    const key = keysOf(input).capped(input.claim);
    const ttlMs = Math.max(1, Math.round(input.pendingTtlMs));
    return (await this.redis.set(key, `pending:${input.owner}`, "PX", ttlMs, "NX")) === "OK";
  }

  async confirmCappedFact(input: DailySpendFactClaim): Promise<void> {
    await this.redis.set(keysOf(input).capped(input.claim), "confirmed", "EX", TTL_SECONDS);
  }

  async releaseCappedFact(input: DailySpendFactClaim): Promise<void> {
    await this.redis.eval(
      RELEASE_CLAIM_SCRIPT,
      1,
      keysOf(input).capped(input.claim),
      `pending:${input.owner}`,
    );
  }
}
