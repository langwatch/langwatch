import type { Redis } from "ioredis";

import {
  LANGY_HANDOFF_TTL_SECONDS,
  LANGY_PARKED_HANDOFF_TTL_SECONDS,
  type LangyTurnHandoff,
  type LangyTurnHandoffLookup,
  LangyTurnHandoffRepository,
  langyTurnHandoffSchema,
} from "../langy-live-turn.repository.ts";

export type LangyHandoffRedis = Pick<Redis, "set" | "get" | "expire">;

/** Redis-backed turn handoff, parked for `LANGY_HANDOFF_TTL_SECONDS`. */
export class LangyTurnHandoffRedisRepository extends LangyTurnHandoffRepository {
  static create(options: { redis: LangyHandoffRedis }): LangyTurnHandoffRedisRepository {
    return new LangyTurnHandoffRedisRepository(options.redis);
  }

  private constructor(private readonly redis: LangyHandoffRedis) {
    super();
  }

  async stash(handoff: LangyTurnHandoff): Promise<void> {
    const parsed = langyTurnHandoffSchema.parse(handoff);
    await this.redis.set(
      `langy:handoff:{${parsed.conversationId}}:${parsed.turnId}`,
      JSON.stringify(parsed),
      "EX",
      parsed.resumeToken ? LANGY_PARKED_HANDOFF_TTL_SECONDS : LANGY_HANDOFF_TTL_SECONDS,
    );
  }

  async read(input: { conversationId: string; turnId: string }): Promise<LangyTurnHandoffLookup> {
    const raw = await this.redis.get(`langy:handoff:{${input.conversationId}}:${input.turnId}`);
    if (raw == null) return { kind: "miss" };
    try {
      // Another release may have stashed it with fields this one no longer reads.
      return { kind: "hit", handoff: langyTurnHandoffSchema.strip().parse(JSON.parse(raw)) };
    } catch {
      return { kind: "miss" };
    }
  }

  async markStopped(input: { conversationId: string; turnId: string }): Promise<void> {
    // The longer TTL: a finished turn's worker keeps refreshing the handoff while it delivers
    // the answer (12 minutes at most), and a parked handoff lives this long to begin with.
    await this.redis.set(
      `langy:stopped:{${input.conversationId}}:${input.turnId}`,
      "1",
      "EX",
      LANGY_PARKED_HANDOFF_TTL_SECONDS,
    );
  }

  async isStopped(input: { conversationId: string; turnId: string }): Promise<boolean> {
    return (
      (await this.redis.get(`langy:stopped:{${input.conversationId}}:${input.turnId}`)) !== null
    );
  }

  async refresh(input: { conversationId: string; turnId: string }): Promise<boolean> {
    const lookup = await this.read(input);
    if (lookup.kind === "miss") return false;
    // A checkpoint gets its full parked lifetime back on every heartbeat; GT
    // only lengthens, so a refresh never cuts what a stash gave it.
    await this.redis.expire(
      `langy:handoff:{${input.conversationId}}:${input.turnId}`,
      lookup.handoff.resumeToken ? LANGY_PARKED_HANDOFF_TTL_SECONDS : LANGY_HANDOFF_TTL_SECONDS,
      "GT",
    );
    return true;
  }
}
