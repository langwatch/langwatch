/**
 * A free organization's judge call holding its dollar (ADR-174 decision 8, revised 2026-12-14):
 * each send adds its worst-case price under one id in the runs' hold store, or is not sent.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import type { InstantEvalJudgeCostCeiling } from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type { InstantEvalJudgeHoldRepository } from "../repositories/instant-eval-judge-hold.repository.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_TTL_MS,
  INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS,
  instantEvalJudgeHeldPriceNanoUsdOf,
  instantEvalJudgeSettledNanoUsdOf,
} from "../rules/instant-eval-judge-hold.rules.ts";

type InstantEvalJudgeCallHoldDeps = Readonly<{
  holds: InstantEvalJudgeHoldRepository;
  organizationId: string;
  holdId: string;
  /** The dollar less what the organization had spent when the call was admitted. */
  limitNanoUsd: number;
  /** A worst-case cost of ours is held at the price it may be charged. */
  markup: number;
  logger: Pick<Logger, "warn">;
}>;

export class InstantEvalJudgeCallHoldService implements InstantEvalJudgeCostCeiling {
  #heldNanoUsd = 0;
  #isRefused = false;
  #isTouched = false;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(private readonly deps: InstantEvalJudgeCallHoldDeps) {}

  static create(deps: InstantEvalJudgeCallHoldDeps): InstantEvalJudgeCallHoldService {
    return new InstantEvalJudgeCallHoldService(deps);
  }

  /** Whether a send was refused for want of room: a call that then billed nothing is refused. */
  get isRefused(): boolean {
    return this.#isRefused;
  }

  /**
   * Adds a send's worst case (our cost) beside every other live hold, atomically; false when it
   * does not fit. A store that cannot answer rejects, so no send goes out unheld.
   */
  hold(costNanoUsd: number): Promise<boolean> {
    if (!Number.isFinite(costNanoUsd) || costNanoUsd < 0) {
      this.#isRefused = true;
      return Promise.resolve(false);
    }
    const nanoUsd = instantEvalJudgeHeldPriceNanoUsdOf({ costNanoUsd, markup: this.deps.markup });
    const turn = this.#queue.then(() => this.#add(nanoUsd));
    this.#queue = turn.catch(() => undefined);
    return turn;
  }

  /** A send's hold stays at its worst case until the call ends; `finish` settles the whole call. */
  settle(): void {}

  /** Lowers the hold to the call's charge, standing until its spend row lands; else drops it. */
  async finish({ priceUsd }: { priceUsd: number | undefined }): Promise<void> {
    await this.#queue;
    const isCharged = priceUsd !== undefined && priceUsd > 0;
    if (!isCharged && !this.#isTouched) return;
    const { holds, organizationId, holdId, limitNanoUsd } = this.deps;
    try {
      if (isCharged) {
        const { isReserved } = await holds.reserve({
          organizationId,
          holdId,
          nanoUsd: instantEvalJudgeSettledNanoUsdOf({ priceUsd }),
          limitNanoUsd,
          ttlMs: INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS,
        });
        // A charge past the room (billed beyond its worst case) is already in the spend row.
        if (isReserved) return;
      }
      await holds.release({ organizationId, holdId });
    } catch (error) {
      this.deps.logger.warn(
        { error, organizationId, holdId },
        "Instant Evals could not settle a judge call's hold; it lapses by itself",
      );
    }
  }

  async #add(nanoUsd: number): Promise<boolean> {
    const { holds, organizationId, holdId, limitNanoUsd } = this.deps;
    const total = this.#heldNanoUsd + nanoUsd;
    this.#isTouched = true;
    const { isReserved } = await holds.reserve({
      organizationId,
      holdId,
      nanoUsd: total,
      limitNanoUsd,
      ttlMs: INSTANT_EVAL_JUDGE_HOLD_TTL_MS,
    });
    if (!isReserved) {
      this.#isRefused = true;
      return false;
    }
    this.#heldNanoUsd = total;
    return true;
  }
}
