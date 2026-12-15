import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";

import { LangyTurnAccessRedisRepository } from "../../repositories/redis/redis.langy-turn-access.repository.ts";

/**
 * The Redis-backed turn access over a Redis whose keys lapse on the given clock, as `EX` does on
 * a real server; the memory double and the memory twin keep every record for ever.
 */
export function lapsingTurnAccess({ now }: { now: () => number }): LangyTurnAccessRedisRepository {
  const held = new Map<string, { value: string; lapsesAt: number }>();
  const redis = memoryRedisDouble({
    script: {
      set: async (...args: unknown[]) => {
        const [key, value, ...options] = args;
        const ex = options.indexOf("EX");
        const lapsesAt = ex >= 0 ? now() + Number(options[ex + 1]) * 1000 : Infinity;
        held.set(String(key), { value: String(value), lapsesAt });
        return "OK";
      },
      get: async (...args: unknown[]) => {
        const record = held.get(String(args[0]));
        return record && now() < record.lapsesAt ? record.value : null;
      },
      expire: async (...args: unknown[]) => {
        const [key, seconds] = args;
        const record = held.get(String(key));
        if (!record || now() >= record.lapsesAt) return 0;
        held.set(String(key), { ...record, lapsesAt: now() + Number(seconds) * 1000 });
        return 1;
      },
    },
  });
  return LangyTurnAccessRedisRepository.create({ redis });
}
