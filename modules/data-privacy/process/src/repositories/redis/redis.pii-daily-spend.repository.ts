import { CachedLuaScript, type LuaScriptRedis } from "@langwatch/group-queue/operational";

import { PiiDailySpendRepository, type PiiSpendDay } from "../pii-daily-spend.repository.ts";

const KEY_PREFIX = "data-privacy:pii-daily-spend:";

/** Kept past the day's end, so a call that crosses midnight still settles on its own day. */
const TTL_MS = 48 * 60 * 60 * 1000;

const RESERVE = new CachedLuaScript(`
local spent = tonumber(redis.call('GET', KEYS[1]) or '0')
if spent + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return 0 end
redis.call('INCRBY', KEYS[1], ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
`);

const SETTLE = new CachedLuaScript(`
if redis.call('INCRBY', KEYS[1], ARGV[1]) < 0 then redis.call('SET', KEYS[1], '0') end
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1
`);

/** Only what the counter calls of a `RedisConnection`. */
export interface PiiDailySpendRedis extends LuaScriptRedis {
  readonly status: string;
}

/**
 * The day's spend every process shares, one script per change, so two processes never both take
 * the last of it. While the connection is not ready it rejects instead of queueing.
 */
export class RedisPiiDailySpendRepository extends PiiDailySpendRepository {
  private constructor(private readonly redis: PiiDailySpendRedis) {
    super();
  }

  static create({ redis }: { redis: PiiDailySpendRedis }): RedisPiiDailySpendRepository {
    return new RedisPiiDailySpendRepository(redis);
  }

  async reserve({
    amountNanoUsd,
    limitNanoUsd,
    ...day
  }: PiiSpendDay & { amountNanoUsd: number; limitNanoUsd: number }): Promise<boolean> {
    const taken = await RESERVE.run(
      this.#connected(),
      1,
      keyOf(day),
      String(Math.ceil(amountNanoUsd)),
      String(Math.floor(limitNanoUsd)),
      String(TTL_MS),
    );
    return taken === 1;
  }

  async settle({
    reservedNanoUsd,
    costNanoUsd,
    ...day
  }: PiiSpendDay & { reservedNanoUsd: number; costNanoUsd: number }): Promise<void> {
    const change = Math.ceil(costNanoUsd) - Math.ceil(reservedNanoUsd);
    await SETTLE.run(this.#connected(), 1, keyOf(day), String(change), String(TTL_MS));
  }

  #connected(): PiiDailySpendRedis {
    if (this.redis.status !== "ready") throw new Error("PII daily spend skipped: not connected");
    return this.redis;
  }
}

function keyOf({ organizationId, day }: PiiSpendDay): string {
  return `${KEY_PREFIX}${organizationId}:${day}`;
}
