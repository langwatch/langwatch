/**
 * The hold a free organization's routed single call takes before anything is sent (ADR-190
 * decision 14), settled to the real charge or released after. None of its steps throws: a store
 * that fails means the call runs unrouted, never refused, and a paid call keeps its verdict.
 */

import type { Logger } from "@langwatch/observability";

import type { InstantEvalJudgeHoldRepository } from "../repositories/instant-eval-judge-hold.repository.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_TTL_MS,
  INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS,
  instantEvalJudgeSettledNanoUsdOf,
} from "../rules/instant-eval-judge-hold.rules.ts";

/** A hold this call took, with what it needs to settle or release it. */
export type InstantEvalJudgeSingleHold = Readonly<{
  organizationId: string;
  holdId: string;
  limitNanoUsd: number;
}>;

const NOT_HELD = { outcome: "not_held" } as const;

export class InstantEvalJudgeSingleHoldService {
  private constructor(
    private readonly holds: InstantEvalJudgeHoldRepository,
    private readonly logger: Pick<Logger, "warn">,
  ) {}

  static create({
    holds,
    logger,
  }: {
    holds: InstantEvalJudgeHoldRepository;
    logger: Pick<Logger, "warn">;
  }): InstantEvalJudgeSingleHoldService {
    return new InstantEvalJudgeSingleHoldService(holds, logger);
  }

  /** Holds the worst case atomically beside every other live hold, or answers not held. */
  async take({
    organizationId,
    holdId,
    nanoUsd,
    limitNanoUsd,
  }: {
    organizationId: string;
    holdId: string;
    nanoUsd: number;
    limitNanoUsd: number;
  }): Promise<
    | Readonly<{ outcome: "held"; hold: InstantEvalJudgeSingleHold }>
    | Readonly<{ outcome: "not_held" }>
  > {
    try {
      const { isReserved } = await this.holds.reserve({
        organizationId,
        holdId,
        nanoUsd,
        limitNanoUsd,
        ttlMs: INSTANT_EVAL_JUDGE_HOLD_TTL_MS,
      });
      if (!isReserved) return NOT_HELD;
      return { outcome: "held", hold: { organizationId, holdId, limitNanoUsd } };
    } catch (error) {
      this.logger.warn(
        { error, organizationId, holdId },
        "Instant Evals could not take a hold for a routed call; the call runs unrouted",
      );
      return NOT_HELD;
    }
  }

  /** Lowers the hold to the real charge, which stands until the spend row has landed. */
  async settle({
    hold,
    priceUsd,
  }: {
    hold: InstantEvalJudgeSingleHold;
    priceUsd: number;
  }): Promise<void> {
    const { organizationId, holdId, limitNanoUsd } = hold;
    try {
      const { isReserved } = await this.holds.reserve({
        organizationId,
        holdId,
        nanoUsd: instantEvalJudgeSettledNanoUsdOf({ priceUsd }),
        limitNanoUsd,
        ttlMs: INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS,
      });
      if (isReserved) return;
    } catch (error) {
      this.logger.warn({ error, organizationId, holdId }, "Instant Evals could not settle a hold");
    }
    await this.release(hold);
  }

  /** Drops the hold; one that cannot be dropped lapses by itself at its lifetime. */
  async release({ organizationId, holdId }: InstantEvalJudgeSingleHold): Promise<void> {
    try {
      await this.holds.release({ organizationId, holdId });
    } catch (error) {
      this.logger.warn(
        { error, organizationId, holdId },
        "Instant Evals could not release a hold; it lapses by itself",
      );
    }
  }
}
