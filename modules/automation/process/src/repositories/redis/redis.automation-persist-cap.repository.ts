/**
 * The daily ceiling, counted fleet-wide on the process's Redis. THE KEY FORMAT
 * IS FROZEN: a live deployment holds today's counters and claims under it.
 */
import { createLogger, type Logger } from "@langwatch/observability";
import type { RedisConnection } from "@langwatch/redis-client";
import type { Instant } from "@langwatch/time";

import { derivePersistCapDay } from "../../rules/persist-cap.rules.ts";
import {
  AutomationPersistCapRepository,
  type PersistCapSlotCount,
  type PersistCapSlotRef,
  type PersistCapTriggerCount,
} from "../automation-persist-cap.repository.ts";
import { MemoryAutomationPersistCapRepository } from "../memory/memory.automation-persist-cap.repository.ts";

const EXPIRE_SECONDS = 90_000;

/** How many count reads run at once: separate hash slots forbid MGET. */
const COUNT_READ_CHUNK = 100;

/**
 * Claim, count and expire atomically. The TTL check retains Redis 6 support and
 * prevents both immortal counters and a sliding expiry.
 */
const CLAIM_AND_COUNT_SCRIPT = `
local claimed = redis.call('SET', KEYS[1], '1', 'EX', ARGV[1], 'NX')
if not claimed then
  return tonumber(redis.call('GET', KEYS[2]) or '0')
end
local count = redis.call('INCR', KEYS[2])
if redis.call('TTL', KEYS[2]) < 0 then
  redis.call('EXPIRE', KEYS[2], ARGV[1])
end
return count
`;

/**
 * As above, but the claim holds the count it was admitted at and a duplicate answers that count,
 * so a retried send keeps the admission it first had. The notify ceiling's keys only.
 */
const CLAIM_AND_COUNT_ADMISSION_SCRIPT = `
local admitted = redis.call('GET', KEYS[1])
if admitted then
  return tonumber(admitted)
end
local count = redis.call('INCR', KEYS[2])
if redis.call('TTL', KEYS[2]) < 0 then
  redis.call('EXPIRE', KEYS[2], ARGV[1])
end
redis.call('SET', KEYS[1], tostring(count), 'EX', ARGV[1])
return count
`;

/** Whose counters a repository keeps: the persist ceiling's (frozen keys) or the notify one's. */
export type PersistCapNamespace = "persist-cap" | "notify-cap";

/** A consume that cannot reach Redis counts per worker and says so; a read failure propagates. */
export class RedisAutomationPersistCapRepository extends AutomationPersistCapRepository {
  static create(input: {
    connection: Pick<RedisConnection, "eval" | "get">;
    logger?: Pick<Logger, "error" | "warn"> | undefined;
    namespace?: PersistCapNamespace;
  }): RedisAutomationPersistCapRepository {
    const logger = input.logger ?? createLogger("langwatch:automations:persist-cap");
    const namespace = input.namespace ?? "persist-cap";
    return new RedisAutomationPersistCapRepository({
      connection: input.connection,
      logger,
      perWorker: MemoryAutomationPersistCapRepository.create({
        logger,
        admission: namespace === "notify-cap",
      }),
      namespace,
    });
  }

  /** `persist-cap:<tag>:<utcDay>`; the braced tag keeps counter and claim in one Cluster slot. */
  static counterKey(
    input: { projectId: string; triggerId: string; now: Instant },
    namespace: PersistCapNamespace = "persist-cap",
  ): string {
    return `${namespace}:${slotTag(input)}:${derivePersistCapDay(input.now)}`;
  }

  /** `persist-cap-claimed:<tag>:<dedupKey>`, sharing the counter's slot. */
  static claimKey(
    input: { projectId: string; triggerId: string; dedupKey: string },
    namespace: PersistCapNamespace = "persist-cap",
  ): string {
    return `${namespace}-claimed:${slotTag(input)}:${input.dedupKey}`;
  }

  readonly #connection: Pick<RedisConnection, "eval" | "get">;
  readonly #logger: Pick<Logger, "error">;
  readonly #perWorker: MemoryAutomationPersistCapRepository;
  readonly #namespace: PersistCapNamespace;

  private constructor({
    connection,
    logger,
    perWorker,
    namespace,
  }: {
    connection: Pick<RedisConnection, "eval" | "get">;
    logger: Pick<Logger, "error">;
    perWorker: MemoryAutomationPersistCapRepository;
    namespace: PersistCapNamespace;
  }) {
    super();
    this.#connection = connection;
    this.#logger = logger;
    this.#perWorker = perWorker;
    this.#namespace = namespace;
  }

  async consumeSlot(slot: PersistCapSlotRef): Promise<PersistCapSlotCount> {
    const key = RedisAutomationPersistCapRepository.counterKey(slot, this.#namespace);
    try {
      const count = await this.#connection.eval(
        this.#namespace === "notify-cap"
          ? CLAIM_AND_COUNT_ADMISSION_SCRIPT
          : CLAIM_AND_COUNT_SCRIPT,
        2,
        RedisAutomationPersistCapRepository.claimKey(slot, this.#namespace),
        key,
        String(EXPIRE_SECONDS),
      );
      return { outcome: "counted", count: Number(count) };
    } catch (error) {
      // A throw would replay the dispatch's side effect; the per-worker count keeps a ceiling.
      this.#logger.error(
        { key, error },
        "Redis error consuming an automation persist cap slot — the ceiling " +
          "is DEGRADED to per-worker in-memory counters until Redis recovers",
      );
      const perWorker = await this.#perWorker.consumeSlot(slot);
      return { outcome: "degraded", count: perWorker.count };
    }
  }

  async findCounts(input: {
    projectId: string;
    triggerIds: readonly string[];
    now: Instant;
  }): Promise<PersistCapTriggerCount[]> {
    const counts: PersistCapTriggerCount[] = [];
    for (let start = 0; start < input.triggerIds.length; start += COUNT_READ_CHUNK) {
      const chunk = input.triggerIds.slice(start, start + COUNT_READ_CHUNK);
      const raw = await Promise.all(
        chunk.map((triggerId) =>
          this.#connection.get(
            RedisAutomationPersistCapRepository.counterKey(
              { projectId: input.projectId, triggerId, now: input.now },
              this.#namespace,
            ),
          ),
        ),
      );
      chunk.forEach((triggerId, index) => {
        counts.push({ triggerId, count: raw[index] ? Number(raw[index]) : 0 });
      });
    }
    return counts;
  }
}

function slotTag({ projectId, triggerId }: { projectId: string; triggerId: string }): string {
  return `{${projectId}:${triggerId}}`;
}
