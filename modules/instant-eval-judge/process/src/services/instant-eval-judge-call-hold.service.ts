/**
 * A free organization's judge call holding its dollar (ADR-174 decision 8, revised 2026-12-14):
 * each send adds its worst-case price under one id in the runs' hold store, or is not sent.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { randomUUID } from "node:crypto";

import {
  INSTANT_EVAL_PRICING,
  type InstantEvalClassification,
  type InstantEvalJudgeCostCeiling,
  type InstantEvalPricing,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type { InstantEvalJudgeHoldRepository } from "../repositories/instant-eval-judge-hold.repository.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_TTL_MS,
  INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS,
  instantEvalJudgeHeldPriceNanoUsdOf,
  instantEvalJudgeHoldIdOf,
  instantEvalJudgeHoldLimitNanoUsd,
  instantEvalJudgeSettledNanoUsdOf,
} from "../rules/instant-eval-judge-hold.rules.ts";
import { instantEvalJudgeUnroutedWorstCaseNanoUsd } from "../rules/instant-eval-judge-route-cost.rules.ts";

type InstantEvalJudgeCallHoldDeps = Readonly<{
  holds: InstantEvalJudgeHoldRepository;
  organizationId: string;
  holdId: string;
  /** The dollar less what the organization had spent when the call was admitted. */
  limitNanoUsd: number;
  /** A worst-case cost of ours is held at the price it may be charged, at this markup. */
  pricing: InstantEvalPricing | undefined;
  logger: Pick<Logger, "warn">;
}>;

export class InstantEvalJudgeCallHoldService implements InstantEvalJudgeCostCeiling {
  #heldNanoUsd = 0;
  #isRefused = false;
  #isTouched = false;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(private readonly deps: InstantEvalJudgeCallHoldDeps) {}

  /** One call's hold on what is left after `spentNanoUsd`, under a fresh hold id. */
  static create({
    spentNanoUsd,
    mintHoldId = randomUUID,
    pricing,
    ...deps
  }: Omit<InstantEvalJudgeCallHoldDeps, "holdId" | "limitNanoUsd" | "pricing"> & {
    spentNanoUsd: bigint;
    /** Its own id source, so a hold never takes a spend request id. */
    mintHoldId?: () => string;
    pricing?: InstantEvalPricing;
  }): InstantEvalJudgeCallHoldService {
    return new InstantEvalJudgeCallHoldService({
      ...deps,
      holdId: instantEvalJudgeHoldIdOf({ mintedId: mintHoldId() }),
      limitNanoUsd: instantEvalJudgeHoldLimitNanoUsd({ spentNanoUsd }),
      pricing,
    });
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
    const { markup } = this.deps.pricing ?? INSTANT_EVAL_PRICING;
    const nanoUsd = instantEvalJudgeHeldPriceNanoUsdOf({ costNanoUsd, markup });
    const turn = this.#queue.then(() => this.#add(nanoUsd));
    this.#queue = turn.catch(() => undefined);
    return turn;
  }

  /** A send's hold stays at its worst case until the call ends; `finish` settles the whole call. */
  settle(): void {}

  /** Holds the hosted classifier's worst case for a call that carries no route: its one send. */
  holdUnrouted({
    text,
    questions,
  }: Pick<InstantEvalClassification, "text" | "questions">): Promise<boolean> {
    const { pricing } = this.deps;
    return this.hold(instantEvalJudgeUnroutedWorstCaseNanoUsd({ text, questions, pricing }));
  }

  /** This hold, or it and a caller's own ceiling, which a send must both fit. */
  besides(ceiling: InstantEvalJudgeCostCeiling | undefined): InstantEvalJudgeCostCeiling {
    if (!ceiling) return this;
    return {
      hold: async (nanoUsd, signal) => {
        if (!(await ceiling.hold(nanoUsd, signal))) return false;
        // The caller's ceiling gives its hold back when this one refuses or cannot answer.
        const giveBack = () => ceiling.settle({ heldNanoUsd: nanoUsd, costNanoUsd: 0 });
        const isHeld = await this.hold(nanoUsd).catch((error: unknown) => {
          giveBack();
          throw error;
        });
        if (!isHeld) giveBack();
        return isHeld;
      },
      settle: (input) => ceiling.settle(input),
    };
  }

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
