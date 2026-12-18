import type { RedisConnection } from "@langwatch/redis-client";

import {
  parseTriggerMicrobatchEntry,
  TRIGGER_MICROBATCH_QUEUE_TTL_MS,
  type TriggerMicrobatchEntry,
} from "../../rules/automation-microbatch.rules.ts";
import {
  AutomationMicrobatchQueueRepository,
  type TriggerMicrobatchEnqueueOutcome,
  type TriggerMicrobatchQueueKey,
  type TriggerMicrobatchQueuedRead,
} from "../automation-microbatch-queue.repository.ts";

const KEY_PREFIX = "automation:microbatch";
/** Every project with queued slots, scored by its latest queueing. */
const PROJECTS_KEY = `${KEY_PREFIX}:projects`;

/** One hash slot per project, so a script over a subject's queue, entries and marks runs. */
function keysOf({ projectId, subject }: TriggerMicrobatchQueueKey) {
  const base = `${KEY_PREFIX}:{${projectId}}`;
  return {
    queue: `${base}:queue:${subject}`,
    entries: `${base}:entries:${subject}`,
    touched: `${base}:touched:${subject}`,
  };
}

/** KEYS: queue, entries, touched. ARGV: slot, entry, now, cap, ttl ms. */
const ENQUEUE_SCRIPT = `
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  redis.call('SADD', KEYS[3], ARGV[1])
  redis.call('PEXPIRE', KEYS[3], ARGV[5])
  return 'present'
end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then return 'full' end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
redis.call('PEXPIRE', KEYS[2], ARGV[5])
return 'queued'
`;

/** KEYS: queue, entries, touched. ARGV: now, limit; the due slots and entries, marks cleared. */
const TAKE_DUE_SCRIPT = `
local slots = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, tonumber(ARGV[2]))
if #slots == 0 then return {} end
local entries = redis.call('HMGET', KEYS[2], unpack(slots))
redis.call('SREM', KEYS[3], unpack(slots))
local out = {}
for i = 1, #slots do
  out[#out + 1] = slots[i]
  out[#out + 1] = entries[i] or ''
end
return out
`;

/** KEYS: queue, entries, touched. ARGV: slots; drops each one not queued again since read. */
const RETIRE_SCRIPT = `
for i = 1, #ARGV do
  if redis.call('SISMEMBER', KEYS[3], ARGV[i]) == 0 then
    redis.call('ZREM', KEYS[1], ARGV[i])
    redis.call('HDEL', KEYS[2], ARGV[i])
  end
end
return 0
`;

/** KEYS: queue, entries. ARGV: ttl ms, due at, then slot and entry pairs; only queued slots. */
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

/** Per project and subject a sorted set of slots by due time and a hash of their entries. */
export class RedisAutomationMicrobatchQueueRepository extends AutomationMicrobatchQueueRepository {
  private constructor(private readonly redis: RedisConnection) {
    super();
  }

  static create({
    connection,
  }: Readonly<{ connection: RedisConnection }>): RedisAutomationMicrobatchQueueRepository {
    return new RedisAutomationMicrobatchQueueRepository(connection);
  }

  async enqueue(
    input: TriggerMicrobatchQueueKey & {
      slot: string;
      entry: TriggerMicrobatchEntry;
      now: number;
      maxQueued: number;
    },
  ): Promise<TriggerMicrobatchEnqueueOutcome> {
    const keys = keysOf(input);
    const outcome = await this.redis.eval(
      ENQUEUE_SCRIPT,
      3,
      keys.queue,
      keys.entries,
      keys.touched,
      input.slot,
      JSON.stringify(input.entry),
      String(input.now),
      String(input.maxQueued),
      String(TRIGGER_MICROBATCH_QUEUE_TTL_MS),
    );
    if (outcome === "full") return "full";
    // Also on `present`: a resent id lists its project again if a crash lost the first listing.
    const listed = await this.redis
      .pipeline()
      .zadd(PROJECTS_KEY, "GT", String(input.now), input.projectId)
      .pexpire(PROJECTS_KEY, TRIGGER_MICROBATCH_QUEUE_TTL_MS)
      .exec();
    // A command error comes back inside the result; the caller's retry lists it via `present`.
    const failed = (listed ?? []).find(([error]) => error !== null)?.[0];
    if (failed) throw failed;
    return outcome === "queued" ? "queued" : "present";
  }

  async findProjects({ limit }: { limit: number }): Promise<string[]> {
    return this.redis.zrange(PROJECTS_KEY, 0, limit - 1);
  }

  async takeDue(
    input: TriggerMicrobatchQueueKey & { now: number; limit: number },
  ): Promise<TriggerMicrobatchQueuedRead[]> {
    const keys = keysOf(input);
    const flat = (await this.redis.eval(
      TAKE_DUE_SCRIPT,
      3,
      keys.queue,
      keys.entries,
      keys.touched,
      String(input.now),
      String(input.limit),
    )) as string[];
    const read: TriggerMicrobatchQueuedRead[] = [];
    for (let index = 0; index + 1 < flat.length; index += 2) {
      const stored = flat[index + 1];
      read.push({
        slot: flat[index] ?? "",
        entry: stored ? parseTriggerMicrobatchEntry(stored) : undefined,
      });
    }
    return read;
  }

  async remove(input: TriggerMicrobatchQueueKey & { slots: readonly string[] }): Promise<void> {
    if (input.slots.length === 0) return;
    const keys = keysOf(input);
    await this.redis
      .multi()
      .zrem(keys.queue, ...input.slots)
      .hdel(keys.entries, ...input.slots)
      .srem(keys.touched, ...input.slots)
      .exec();
  }

  async retire(input: TriggerMicrobatchQueueKey & { slots: readonly string[] }): Promise<void> {
    if (input.slots.length === 0) return;
    const keys = keysOf(input);
    await this.redis.eval(RETIRE_SCRIPT, 3, keys.queue, keys.entries, keys.touched, ...input.slots);
  }

  async retry(
    input: TriggerMicrobatchQueueKey & {
      entries: readonly Readonly<{ slot: string; entry: TriggerMicrobatchEntry }>[];
      dueAt: number;
    },
  ): Promise<void> {
    if (input.entries.length === 0) return;
    const keys = keysOf(input);
    await this.redis.eval(
      RETRY_SCRIPT,
      2,
      keys.queue,
      keys.entries,
      String(TRIGGER_MICROBATCH_QUEUE_TTL_MS),
      String(input.dueAt),
      ...input.entries.flatMap(({ slot, entry }) => [slot, JSON.stringify(entry)]),
    );
  }

  async clear(input: TriggerMicrobatchQueueKey): Promise<void> {
    const keys = keysOf(input);
    await this.redis.del(keys.queue, keys.entries, keys.touched);
  }

  async settleProject({ projectId, now }: { projectId: string; now: number }): Promise<void> {
    const held = async () => {
      const [traces, evaluations] = await Promise.all([
        this.redis.zcard(keysOf({ projectId, subject: "traces" }).queue),
        this.redis.zcard(keysOf({ projectId, subject: "evaluations" }).queue),
      ]);
      return traces + evaluations > 0;
    };
    const relist = () =>
      this.redis
        .multi()
        .zadd(PROJECTS_KEY, "NX", String(now), projectId)
        .pexpire(PROJECTS_KEY, TRIGGER_MICROBATCH_QUEUE_TTL_MS)
        .exec();
    if (await held()) {
      await relist();
      return;
    }
    await this.redis.zrem(PROJECTS_KEY, projectId);
    // An enqueue between the check and the removal is seen here; a failed recheck lists it again.
    let isHeld = true;
    try {
      isHeld = await held();
    } finally {
      if (isHeld) await relist();
    }
  }
}
