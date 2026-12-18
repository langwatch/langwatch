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

/** One hash slot per project, so a script over a subject's queue and entries runs. */
function keysOf({ projectId, subject }: TriggerMicrobatchQueueKey) {
  const base = `${KEY_PREFIX}:{${projectId}}`;
  return { queue: `${base}:queue:${subject}`, entries: `${base}:entries:${subject}` };
}

/** KEYS: queue, entries. ARGV: slot, entry, now, cap, ttl ms. */
const ENQUEUE_SCRIPT = `
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then return 'present' end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then return 'full' end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
redis.call('PEXPIRE', KEYS[2], ARGV[5])
return 'queued'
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
      2,
      keys.queue,
      keys.entries,
      input.slot,
      JSON.stringify(input.entry),
      String(input.now),
      String(input.maxQueued),
      String(TRIGGER_MICROBATCH_QUEUE_TTL_MS),
    );
    if (outcome === "full") return "full";
    // Also on `present`: a resent id lists its project again if a crash lost the first listing.
    await this.redis
      .pipeline()
      .zadd(PROJECTS_KEY, "GT", String(input.now), input.projectId)
      .pexpire(PROJECTS_KEY, TRIGGER_MICROBATCH_QUEUE_TTL_MS)
      .exec();
    return outcome === "queued" ? "queued" : "present";
  }

  async findProjects({ limit }: { limit: number }): Promise<string[]> {
    return this.redis.zrange(PROJECTS_KEY, 0, limit - 1);
  }

  async takeDue(
    input: TriggerMicrobatchQueueKey & { now: number; limit: number },
  ): Promise<TriggerMicrobatchQueuedRead[]> {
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
      return { slot, entry: stored ? parseTriggerMicrobatchEntry(stored) : undefined };
    });
  }

  async remove(input: TriggerMicrobatchQueueKey & { slots: readonly string[] }): Promise<void> {
    if (input.slots.length === 0) return;
    const keys = keysOf(input);
    await this.redis
      .multi()
      .zrem(keys.queue, ...input.slots)
      .hdel(keys.entries, ...input.slots)
      .exec();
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
    await this.redis.del(keys.queue, keys.entries);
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
