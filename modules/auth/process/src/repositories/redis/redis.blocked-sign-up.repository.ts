import { blockedSignUpDoorSchema, blockedSignUpReasonSchema } from "@langwatch/auth-contract";
import type { RedisConnection } from "@langwatch/redis-client";
import { z } from "zod";

import {
  BLOCKED_SIGN_UP_TTL_MS,
  type BlockedSignUpRecord,
  type BlockedSignUpRepository,
} from "../blocked-sign-up.repository.ts";

const TTL_SECONDS = Math.ceil(BLOCKED_SIGN_UP_TTL_MS / 1000);

const keptSchema = z.object({
  blockId: z.string(),
  email: z.string(),
  reason: blockedSignUpReasonSchema,
  door: blockedSignUpDoorSchema,
  country: z.string().nullable(),
  at: z.number(),
});

type BlockedSignUpRedis = Pick<RedisConnection, "set" | "get">;

/** One key per refused sign-up, expiring on its own after 24 hours. */
export class RedisBlockedSignUpRepository implements BlockedSignUpRepository {
  private constructor(private readonly redis: BlockedSignUpRedis) {}

  static create(redis: BlockedSignUpRedis): RedisBlockedSignUpRepository {
    return new RedisBlockedSignUpRepository(redis);
  }

  /** The one key a refused sign-up is kept under; a test reads its expiry. */
  static keyOf(blockId: string): string {
    return `auth:blocked-sign-up:${blockId}`;
  }

  async record(input: BlockedSignUpRecord): Promise<void> {
    await this.redis.set(
      RedisBlockedSignUpRepository.keyOf(input.blockId),
      JSON.stringify(input),
      "EX",
      TTL_SECONDS,
    );
  }

  async find(input: Readonly<{ blockId: string }>): Promise<BlockedSignUpRecord[]> {
    const kept = await this.redis.get(RedisBlockedSignUpRepository.keyOf(input.blockId));
    if (kept === null) return [];
    const parsed = keptSchema.safeParse(safeJson(kept));
    return parsed.success ? [parsed.data] : [];
  }
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
