import type { RedisConnection } from "@langwatch/redis-client";
import { z } from "zod";

import {
  BLOCKED_SIGN_UPS_KEPT_PER_MINUTE,
  type BlockedSignUpEntry,
  type BlockedSignUpTally,
  type BlockedSignUpTallyRepository,
} from "../blocked-sign-up-tally.repository.ts";

/** Long enough for the summary that reads a minute just after it closes. */
const TTL_SECONDS = 10 * 60;

const keptSchema = z.object({
  email: z.string(),
  reason: z.string(),
  country: z.string().nullable(),
});

type TallyRedis = Pick<RedisConnection, "multi" | "get" | "lrange">;

/** A counter and a capped list per minute, both expiring on their own. */
export class RedisBlockedSignUpTallyRepository implements BlockedSignUpTallyRepository {
  private constructor(private readonly redis: TallyRedis) {}

  static create(redis: TallyRedis): RedisBlockedSignUpTallyRepository {
    return new RedisBlockedSignUpTallyRepository(redis);
  }

  async record(input: Readonly<{ minute: number; blocked: BlockedSignUpEntry }>): Promise<number> {
    const keys = keysOf(input.minute);
    const replies = await this.redis
      .multi()
      .incr(keys.count)
      .expire(keys.count, TTL_SECONDS)
      .exec();
    const position = Number(replies?.[0]?.[1] ?? 0);
    if (position > 1 && position <= BLOCKED_SIGN_UPS_KEPT_PER_MINUTE + 1) {
      await this.redis
        .multi()
        .rpush(keys.kept, JSON.stringify(input.blocked))
        .expire(keys.kept, TTL_SECONDS)
        .exec();
    }
    return position;
  }

  async rest(input: Readonly<{ minute: number }>): Promise<BlockedSignUpTally> {
    const keys = keysOf(input.minute);
    const [counted, kept] = await Promise.all([
      this.redis.get(keys.count),
      this.redis.lrange(keys.kept, 0, -1),
    ]);
    return {
      total: Math.max(0, Number(counted ?? 0) - 1),
      blocked: kept.flatMap((entry) => {
        const parsed = keptSchema.safeParse(safeJson(entry));
        return parsed.success ? [parsed.data] : [];
      }),
    };
  }
}

const keysOf = (minute: number) => ({
  count: `auth:blocked-sign-ups:${minute}:count`,
  kept: `auth:blocked-sign-ups:${minute}:kept`,
});

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
