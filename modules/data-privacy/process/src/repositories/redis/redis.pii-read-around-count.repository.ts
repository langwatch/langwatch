import { CachedLuaScript, type LuaScriptRedis } from "@langwatch/group-queue/operational";

import type { ReadAroundCounts } from "../../rules/pii-read-around-counts.rules.ts";
import {
  type CountedDay,
  type CountsOfDay,
  type DaysAsked,
  PiiReadAroundCountRepository,
} from "../pii-read-around-count.repository.ts";

const KEY_PREFIX = "data-privacy:pii-read-around-count:";

/** Longer than the week or month a config is tried for. */
const TTL_MS = 40 * 24 * 60 * 60 * 1000;

const ADD = new CachedLuaScript(`
for at = 2, #ARGV, 2 do redis.call('HINCRBY', KEYS[1], ARGV[at], ARGV[at + 1]) end
redis.call('PEXPIRE', KEYS[1], ARGV[1])
return 1
`);

/** Only what the counts call of a `RedisConnection`. */
export interface PiiReadAroundCountRedis extends LuaScriptRedis {
  readonly status: string;
  hgetall(key: string): Promise<Record<string, string>>;
}

/** The counts every process adds to. While the connection is not ready it rejects, never queues. */
export class RedisPiiReadAroundCountRepository extends PiiReadAroundCountRepository {
  private constructor(private readonly redis: PiiReadAroundCountRedis) {
    super();
  }

  static create({ redis }: { redis: PiiReadAroundCountRedis }): RedisPiiReadAroundCountRepository {
    return new RedisPiiReadAroundCountRepository(redis);
  }

  async add({ projectId, day, counts }: CountedDay & { counts: ReadAroundCounts }): Promise<void> {
    const changes = Object.entries(counts).flatMap(([name, count]) => [name, String(count)]);
    await ADD.run(this.#connected(), 1, keyOf({ projectId, day }), String(TTL_MS), ...changes);
  }

  async findDays({ projectId, days }: DaysAsked): Promise<CountsOfDay[]> {
    const redis = this.#connected();
    const kept = await Promise.all(days.map((day) => redis.hgetall(keyOf({ projectId, day }))));
    return days.flatMap((day, index) => {
      const counts = kept[index] ?? {};
      return Object.keys(counts).length > 0 ? [{ day, counts: countsOf(counts) }] : [];
    });
  }

  #connected(): PiiReadAroundCountRedis {
    if (this.redis.status !== "ready") throw new Error("PII window counts skipped: not connected");
    return this.redis;
  }
}

function countsOf(kept: Record<string, string>): ReadAroundCounts {
  return {
    wholeCharacters: Number(kept.wholeCharacters ?? 0),
    windows: Number(kept.windows ?? 0),
    characters: Number(kept.characters ?? 0),
    distinctCharacters: Number(kept.distinctCharacters ?? 0),
    unsearchedCharacters: Number(kept.unsearchedCharacters ?? 0),
  };
}

function keyOf({ projectId, day }: CountedDay): string {
  return `${KEY_PREFIX}${projectId}:${day}`;
}
