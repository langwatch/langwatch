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
  };
}

/** KEYS: queue, entries, monitors. ARGV: trace id, entry, now, cap, ttl ms, monitor id. */
const ENQUEUE_SCRIPT = `
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then return 'present' end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then return 'full' end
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

/** KEYS: projects. ARGV: project id, run start. Kept when queued for since the run started. */
const SETTLE_PROJECT_SCRIPT = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if score and tonumber(score) <= tonumber(ARGV[2]) then redis.call('ZREM', KEYS[1], ARGV[1]) end
return 1
`;

/** Per project a set of monitors; per monitor a sorted set of trace ids by due time and entries. */
export class RedisEvaluationMicrobatchQueueRepository implements EvaluationMicrobatchQueueRepository {
  private constructor(private readonly redis: RedisConnection) {}

  static create({
    redis,
  }: Readonly<{ redis: RedisConnection }>): RedisEvaluationMicrobatchQueueRepository {
    return new RedisEvaluationMicrobatchQueueRepository(redis);
  }

  async enqueue(
    input: MicrobatchMonitorKey & {
      traceId: string;
      entry: MicrobatchQueuedTrace;
      now: number;
      maxQueued: number;
    },
  ): Promise<MicrobatchEnqueueOutcome> {
    const keys = keysOf(input);
    const outcome = await this.redis.eval(
      ENQUEUE_SCRIPT,
      3,
      keys.queue,
      keys.entries,
      keys.monitors,
      input.traceId,
      JSON.stringify(input.entry),
      String(input.now),
      String(input.maxQueued),
      String(MICROBATCH_QUEUE_TTL_MS),
      input.monitorId,
    );
    if (outcome !== "queued") return outcome === "full" ? "full" : "present";
    // GT adds a new project and moves a listed one to its latest queueing, never back.
    await this.redis
      .pipeline()
      .zadd(PROJECTS_KEY, "GT", String(input.now), input.projectId)
      .pexpire(PROJECTS_KEY, MICROBATCH_QUEUE_TTL_MS)
      .exec();
    return "queued";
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
    const traceIds = await this.redis.zrangebyscore(
      keys.queue,
      "-inf",
      String(input.now),
      "LIMIT",
      0,
      input.limit,
    );
    if (traceIds.length === 0) return [];
    const raw = await this.redis.hmget(keys.entries, ...traceIds);
    return traceIds.map((traceId, index) => {
      const stored = raw[index];
      const parsed = stored ? parseQueuedTrace(stored) : undefined;
      return { traceId, entry: parsed?.kind === "read" ? parsed.entry : undefined };
    });
  }

  async remove(input: MicrobatchMonitorKey & { traceIds: readonly string[] }): Promise<void> {
    if (input.traceIds.length === 0) return;
    const keys = keysOf(input);
    await this.redis
      .multi()
      .zrem(keys.queue, ...input.traceIds)
      .hdel(keys.entries, ...input.traceIds)
      .exec();
  }

  async retry(
    input: MicrobatchMonitorKey & {
      traces: readonly Readonly<{ traceId: string; entry: MicrobatchQueuedTrace }>[];
      dueAt: number;
    },
  ): Promise<void> {
    if (input.traces.length === 0) return;
    const keys = keysOf(input);
    const transaction = this.redis.multi();
    for (const { traceId, entry } of input.traces) {
      transaction.zadd(keys.queue, "XX", String(input.dueAt), traceId);
      transaction.hset(keys.entries, traceId, JSON.stringify(entry));
    }
    await transaction.exec();
  }

  async clearMonitor(input: MicrobatchMonitorKey): Promise<void> {
    const keys = keysOf(input);
    await this.redis
      .multi()
      .del(keys.queue, keys.entries)
      .srem(keys.monitors, input.monitorId)
      .exec();
  }

  async settleMonitor(input: MicrobatchMonitorKey): Promise<void> {
    const keys = keysOf(input);
    await this.redis.eval(SETTLE_MONITOR_SCRIPT, 2, keys.queue, keys.monitors, input.monitorId);
  }

  async settleProject({
    projectId,
    runStartedAt,
  }: {
    projectId: string;
    runStartedAt: number;
  }): Promise<void> {
    if ((await this.redis.scard(keysOf({ projectId }).monitors)) > 0) return;
    await this.redis.eval(SETTLE_PROJECT_SCRIPT, 1, PROJECTS_KEY, projectId, String(runStartedAt));
  }
}
