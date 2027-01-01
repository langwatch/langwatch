import type { Redis } from "ioredis";

import {
  type LangyUiActionPendingRead,
  LangyUiActionRepository,
  type LangyUiActionResultWait,
  type PendingUiAction,
  pendingUiActionSchema,
} from "../langy-ui-action.repository.ts";

/**
 * The Redis keys of one action. The claim holds the claimant alone, as older servers read it. The
 * attempt's braces are a hash tag, so a cluster keeps it on the claim's slot, as the script needs.
 */
export const uiActionKeys = {
  pending: (actionId: string): string => `langy:ui:pending:${actionId}`,
  claim: (actionId: string): string => `langy:ui:claim:${actionId}`,
  attempt: (actionId: string): string => `langy:ui:claim-attempt:{langy:ui:claim:${actionId}}`,
  result: (actionId: string): string => `langy:ui:result:${actionId}`,
};

/**
 * Claims and records the attempt in one step: were the attempt a second write, a failure between
 * the two would leave the winner's own second ask refused.
 */
const CLAIM_WITH_ATTEMPT =
  "if redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3], 'NX') then\n" +
  "  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])\n" +
  "  return 1\n" +
  "end\n" +
  "if redis.call('GET', KEYS[2]) == ARGV[2] then return 1 end\n" +
  "return 0";

/** The connection the blocking result wait duplicates for itself. */
export type UiActionBlockingRedis = Pick<Redis, "blpop" | "disconnect">;

/** The Redis surface the channel needs (ioredis satisfies it). */
export type UiActionRedis = Pick<Redis, "set" | "get" | "del" | "eval" | "lpush" | "expire"> & {
  /** ioredis duplicate: a dedicated connection for the blocking wait. */
  duplicate(): UiActionBlockingRedis;
};

/** The channel's rows in the process's Redis: SET NX claims, BLPOP waits. */
export class RedisLangyUiActionRepository extends LangyUiActionRepository {
  static create(deps: { redis: UiActionRedis }): RedisLangyUiActionRepository {
    return new RedisLangyUiActionRepository(deps.redis);
  }

  private constructor(private readonly redis: UiActionRedis) {
    super();
  }

  async publishPending(input: {
    actionId: string;
    pending: PendingUiAction;
    ttlSeconds: number;
  }): Promise<void> {
    await this.redis.set(
      uiActionKeys.pending(input.actionId),
      JSON.stringify(input.pending),
      "EX",
      input.ttlSeconds,
    );
  }

  async readPending(actionId: string): Promise<LangyUiActionPendingRead> {
    const raw = await this.redis.get(uiActionKeys.pending(actionId));
    if (!raw) return { kind: "miss" };
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return { kind: "miss" };
    }
    // A record written before the turn's user was pinned names nobody, so no session may act on it.
    const parsed = pendingUiActionSchema.safeParse(json);
    return parsed.success ? { kind: "hit", pending: parsed.data } : { kind: "miss" };
  }

  async dropPending(actionId: string): Promise<void> {
    await this.redis.del(uiActionKeys.pending(actionId));
  }

  async claim(input: {
    actionId: string;
    claimant: string;
    attemptId?: string | undefined;
    ttlSeconds: number;
  }): Promise<{ isClaimed: boolean }> {
    const { actionId, claimant, attemptId, ttlSeconds } = input;
    const claimKey = uiActionKeys.claim(actionId);
    if (attemptId === undefined) {
      const set = await this.redis.set(claimKey, claimant, "EX", ttlSeconds, "NX");
      return { isClaimed: set === "OK" };
    }
    const claimed = await this.redis.eval(
      CLAIM_WITH_ATTEMPT,
      2,
      claimKey,
      uiActionKeys.attempt(actionId),
      claimant,
      `${claimant}:${attemptId}`,
      ttlSeconds,
    );
    return { isClaimed: claimed === 1 };
  }

  async isClaimedBy(input: { actionId: string; claimant: string }): Promise<boolean> {
    return (await this.redis.get(uiActionKeys.claim(input.actionId))) === input.claimant;
  }

  async pushResult(input: { actionId: string; raw: string; ttlSeconds: number }): Promise<void> {
    await this.redis.lpush(uiActionKeys.result(input.actionId), input.raw);
    await this.redis.expire(uiActionKeys.result(input.actionId), input.ttlSeconds);
  }

  openResultWait(): LangyUiActionResultWait {
    const blocking = this.redis.duplicate();
    return {
      next: async ({ actionId, timeoutSeconds }) => {
        const popped = await blocking.blpop(uiActionKeys.result(actionId), timeoutSeconds);
        return popped ? { kind: "result", raw: popped[1] } : { kind: "timeout" };
      },
      release: () => blocking.disconnect(),
    };
  }
}
