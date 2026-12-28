import type { RedisConnection } from "@langwatch/redis-client";

import {
  MICROBATCH_QUEUE_TTL_MS,
  parseQueuedTrace,
  type MicrobatchQueuedTrace,
} from "../../rules/evaluation-microbatch.rules.ts";
import type {
  EvaluationMicrobatchQueueRepository,
  MicrobatchEnqueueOutcome,
  MicrobatchMonitorKey,
  MicrobatchQueuedRead,
  MicrobatchStatementKey,
} from "../evaluation-microbatch-queue.repository.ts";

const KEY_PREFIX = "evaluation:microbatch";
/** Every project with queued traces, scored by its latest queueing. */
const PROJECTS_KEY = `${KEY_PREFIX}:projects`;

/** One hash slot per project, so a script over a monitor's keys and its project's set runs. */
function keysOf({ projectId, monitorId }: { projectId: string; monitorId?: string }) {
  const base = `${KEY_PREFIX}:{${projectId}}`;
  return {
    monitors: `${base}:monitors`,
    queue: `${base}:queue:${monitorId ?? ""}`,
    entries: `${base}:entries:${monitorId ?? ""}`,
    queued: (slot: string) => `${base}:queued:${monitorId ?? ""}:${slot}`,
  };
}

function refusalKeyOf({ projectId, monitorId, revision, statement }: MicrobatchStatementKey) {
  return `${KEY_PREFIX}:{${projectId}}:refused:${monitorId}:${revision}:${statement}`;
}

/** KEYS: first refusal. ARGV: at, ttl ms. The first of two workers' writes stands. */
const KEEP_FIRST_REFUSAL_SCRIPT = `
redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2])
return redis.call('GET', KEYS[1])
`;

/**
 * KEYS: queue, entries, monitors, queued marker. ARGV: slot, entry, now, cap, ttl ms, monitor id,
 * remember ms (empty for none): a remembered slot stays present after it drains.
 */
const ENQUEUE_SCRIPT = `
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then return 'present' end
if ARGV[7] ~= '' and redis.call('EXISTS', KEYS[4]) == 1 then return 'present' end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then return 'full' end
if ARGV[7] ~= '' then redis.call('SET', KEYS[4], '1', 'PX', ARGV[7]) end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
redis.call('SADD', KEYS[3], ARGV[6])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
redis.call('PEXPIRE', KEYS[2], ARGV[5])
redis.call('PEXPIRE', KEYS[3], ARGV[5])
return 'queued'
`;

/** KEYS: queue, monitors. ARGV: monitor id. */
const SETTLE_MONITOR_SCRIPT = `
if redis.call('ZCARD', KEYS[1]) == 0 then redis.call('SREM', KEYS[2], ARGV[1]) end
return 1
`;

/**
 * KEYS: queue, entries. ARGV: ttl ms, due at, then slot and entry pairs. Writes only traces
 * still queued, and keeps what it wrote on the queue's expiry.
 */
const RETRY_SCRIPT = `
local written = 0
for i = 3, #ARGV, 2 do
  if redis.call('ZSCORE', KEYS[1], ARGV[i]) then
    redis.call('ZADD', KEYS[1], 'XX', ARGV[2], ARGV[i])
    redis.call('HSET', KEYS[2], ARGV[i], ARGV[i + 1])
    written = written + 1
  end
end
if written > 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  redis.call('PEXPIRE', KEYS[2], ARGV[1])
end
return written
`;

/** Per project a set of monitors; per monitor a sorted set of slots by due time and entries. */
export class RedisEvaluationMicrobatchQueueRepository implements EvaluationMicrobatchQueueRepository {
  private constructor(private readonly redis: RedisConnection) {}

  static create({
    redis,
  }: Readonly<{ redis: RedisConnection }>): RedisEvaluationMicrobatchQueueRepository {
    return new RedisEvaluationMicrobatchQueueRepository(redis);
  }

  async enqueue(
    input: MicrobatchMonitorKey & {
      slot: string;
      entry: MicrobatchQueuedTrace;
      now: number;
      maxQueued: number;
      rememberMs?: number;
    },
  ): Promise<MicrobatchEnqueueOutcome> {
    const keys = keysOf(input);
    const outcome = await this.redis.eval(
      ENQUEUE_SCRIPT,
      4,
      keys.queue,
      keys.entries,
      keys.monitors,
      keys.queued(input.slot),
      input.slot,
      JSON.stringify(input.entry),
      String(input.now),
      String(input.maxQueued),
      String(MICROBATCH_QUEUE_TTL_MS),
      input.monitorId,
      input.rememberMs === undefined ? "" : String(input.rememberMs),
    );
    if (outcome === "full") return "full";
    // Also on `present`: a resent trace lists its project again if a crash lost the first listing.
    // GT adds a new project and moves a listed one to its latest queueing, never back.
    const listed = await this.redis
      .pipeline()
      .zadd(PROJECTS_KEY, "GT", String(input.now), input.projectId)
      .pexpire(PROJECTS_KEY, MICROBATCH_QUEUE_TTL_MS)
      .exec();
    // A command error comes back inside the result; the caller's retry lists it via `present`.
    const failed = (listed ?? []).find(([error]) => error !== null)?.[0];
    if (failed) throw failed;
    return outcome === "queued" ? "queued" : "present";
  }

  async findProjects({ limit }: { limit: number }): Promise<string[]> {
    return this.redis.zrange(PROJECTS_KEY, 0, limit - 1);
  }

  async findMonitors({ projectId }: { projectId: string }): Promise<string[]> {
    return this.redis.smembers(keysOf({ projectId }).monitors);
  }

  async takeDue(
    input: MicrobatchMonitorKey & { now: number; limit: number },
  ): Promise<MicrobatchQueuedRead[]> {
    const keys = keysOf(input);
    const slots = await this.redis.zrangebyscore(
      keys.queue,
      "-inf",
      String(input.now),
      "LIMIT",
      0,
      input.limit,
    );
    if (slots.length === 0) return [];
    const raw = await this.redis.hmget(keys.entries, ...slots);
    return slots.map((slot, index) => {
      const stored = raw[index];
      const parsed = stored ? parseQueuedTrace(stored) : undefined;
      return { slot, entry: parsed?.kind === "read" ? parsed.entry : undefined };
    });
  }

  async remove(input: MicrobatchMonitorKey & { slots: readonly string[] }): Promise<void> {
    if (input.slots.length === 0) return;
    const keys = keysOf(input);
    await this.redis
      .multi()
      .zrem(keys.queue, ...input.slots)
      .hdel(keys.entries, ...input.slots)
      .exec();
  }

  async retry(
    input: MicrobatchMonitorKey & {
      traces: readonly Readonly<{ slot: string; entry: MicrobatchQueuedTrace }>[];
      dueAt: number;
    },
  ): Promise<void> {
    if (input.traces.length === 0) return;
    const keys = keysOf(input);
    await this.redis.eval(
      RETRY_SCRIPT,
      2,
      keys.queue,
      keys.entries,
      String(MICROBATCH_QUEUE_TTL_MS),
      String(input.dueAt),
      ...input.traces.flatMap(({ slot, entry }) => [slot, JSON.stringify(entry)]),
    );
  }

  async clearMonitor(input: MicrobatchMonitorKey): Promise<void> {
    const keys = keysOf(input);
    await this.redis
      .multi()
      .del(keys.queue, keys.entries)
      .srem(keys.monitors, input.monitorId)
      .exec();
  }

  async keepFirstRefusal(input: MicrobatchStatementKey & { at: number }): Promise<number> {
    const first = await this.redis.eval(
      KEEP_FIRST_REFUSAL_SCRIPT,
      1,
      refusalKeyOf(input),
      String(input.at),
      String(MICROBATCH_QUEUE_TTL_MS),
    );
    return Number(first);
  }

  async clearRefusal(input: MicrobatchStatementKey): Promise<void> {
    await this.redis.del(refusalKeyOf(input));
  }

  async settleMonitor(input: MicrobatchMonitorKey): Promise<void> {
    const keys = keysOf(input);
    await this.redis.eval(SETTLE_MONITOR_SCRIPT, 2, keys.queue, keys.monitors, input.monitorId);
  }

  async settleProject({ projectId, now }: { projectId: string; now: number }): Promise<void> {
    const monitors = keysOf({ projectId }).monitors;
    const relist = () =>
      this.redis
        .multi()
        .zadd(PROJECTS_KEY, "NX", String(now), projectId)
        .pexpire(PROJECTS_KEY, MICROBATCH_QUEUE_TTL_MS)
        .exec();
    // A project still holding traces is listed again, should a listing have been lost.
    if ((await this.redis.scard(monitors)) > 0) {
      await relist();
      return;
    }
    await this.redis.zrem(PROJECTS_KEY, projectId);
    // Enqueue adds the monitor before listing the project: one added since the first check is
    // seen here, or its listing lands after this removal. A failed recheck lists it again.
    let isHeld = true;
    try {
      isHeld = (await this.redis.scard(monitors)) > 0;
    } finally {
      if (isHeld) await relist();
    }
  }
}
