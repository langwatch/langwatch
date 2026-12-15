import type { Redis } from "ioredis";

import {
  LANGY_TURN_ACCESS_TTL_SECONDS,
  LANGY_TURN_SENDER_TTL_SECONDS,
  type LangyTurnAccess,
  LangyTurnAccessRepository,
  langyTurnAccessSchema,
  type LangyTurnHandoffRepository,
} from "../langy-live-turn.repository.ts";

type LangyAccessRedis = Pick<Redis, "get" | "set">;
type LangyHandoffReader = Pick<LangyTurnHandoffRepository, "read">;

/** Redis-backed turn access, keyed by conversation so a turn's slot hashes together. */
export class LangyTurnAccessRedisRepository extends LangyTurnAccessRepository {
  static create(options: {
    redis: LangyAccessRedis;
    handoffs: LangyHandoffReader;
  }): LangyTurnAccessRedisRepository {
    return new LangyTurnAccessRedisRepository(options.redis, options.handoffs);
  }

  private constructor(
    private readonly redis: LangyAccessRedis,
    private readonly handoffs: LangyHandoffReader,
  ) {
    super();
  }

  async grant(access: LangyTurnAccess): Promise<void> {
    const parsed = langyTurnAccessSchema.parse(access);
    await Promise.all([
      this.redis.set(
        `langy:turn-access:{${parsed.conversationId}}:${parsed.turnId}`,
        JSON.stringify(parsed),
        "EX",
        LANGY_TURN_ACCESS_TTL_SECONDS,
      ),
      this.redis.set(senderKey(parsed), parsed.userId, "EX", LANGY_TURN_SENDER_TTL_SECONDS),
    ]);
  }

  async findTurnSender(turn: Omit<LangyTurnAccess, "userId">): Promise<string | null> {
    return this.redis.get(senderKey(turn));
  }

  async refreshTurnSender(turn: Omit<LangyTurnAccess, "userId">): Promise<void> {
    const lookup = await this.handoffs.read(turn);
    if (lookup.kind === "miss" || lookup.handoff.projectId !== turn.projectId) return;
    const sender = lookup.handoff.actorUserId;
    await this.redis.set(senderKey(turn), sender, "EX", LANGY_TURN_SENDER_TTL_SECONDS);
  }

  async isTurnActor(access: LangyTurnAccess): Promise<boolean> {
    const raw = await this.redis.get(
      `langy:turn-access:{${access.conversationId}}:${access.turnId}`,
    );
    if (raw == null) return false;
    try {
      const stored = langyTurnAccessSchema.parse(JSON.parse(raw));
      return stored.projectId === access.projectId && stored.userId === access.userId;
    } catch {
      return false;
    }
  }
}

/** The project is in the key so a turn id never answers for another project. */
function senderKey(turn: Omit<LangyTurnAccess, "userId">): string {
  return `langy:turn-sender:{${turn.conversationId}}:${turn.projectId}:${turn.turnId}`;
}
