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

import type {
  InstantEvalJudgeHoldOutcome,
  InstantEvalJudgeHoldRepository,
} from "../repositories/instant-eval-judge-hold.repository.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_RENEW_MS,
  INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS,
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
  #heldBesideNanoUsd = 0;
  #isRefused = false;
  #isUnavailable = false;
  #isTouched = false;
  #queue: Promise<unknown> = Promise.resolve();
  #renewal: ReturnType<typeof setInterval> | undefined;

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

  /** Whether the store could not answer a send's hold in time: that send was not sent. */
  get isUnavailable(): boolean {
    return this.#isUnavailable;
  }

  /** What the organization's other live holds came to when a send was last refused. */
  get heldBesideNanoUsd(): number {
    return this.#heldBesideNanoUsd;
  }

  /**
   * Adds a send's worst case (our cost) beside every other live hold, atomically; false when it
   * does not fit or the store cannot answer in time, so no send goes out unheld.
   */
  hold(costNanoUsd: number): Promise<boolean> {
    if (!Number.isFinite(costNanoUsd) || costNanoUsd < 0) {
      this.#isRefused = true;
      return Promise.resolve(false);
    }
    // A store that did not answer once is not waited on again within the same call.
    if (this.#isUnavailable) return Promise.resolve(false);
    const nanoUsd = this.#priceOf(costNanoUsd);
    const turn = this.#queue
      .then(() => this.#add(nanoUsd))
      .catch((error: unknown) => {
        this.#isUnavailable = true;
        this.#warn({ error, message: "Instant Evals could not hold a send; it is not sent" });
        return false;
      });
    this.#queue = turn.catch(() => undefined);
    return turn;
  }

  /** Lowers the hold by what a send was held past its cost; a store that fails keeps it higher. */
  settle({ heldNanoUsd, costNanoUsd }: { heldNanoUsd: number; costNanoUsd: number }): void {
    const freed = this.#priceOf(heldNanoUsd) - this.#priceOf(costNanoUsd);
    if (!(freed > 0)) return;
    this.#queue = this.#queue
      .then(() => this.#reserve(Math.max(0, this.#heldNanoUsd - freed), "unchecked"))
      .then((outcome) => {
        if (outcome.isReserved) this.#heldNanoUsd = Math.max(0, this.#heldNanoUsd - freed);
      })
      .catch((error: unknown) =>
        this.#warn({ error, message: "Instant Evals kept a send's hold" }),
      );
  }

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
      settle: (input) => {
        ceiling.settle(input);
        this.settle(input);
      },
    };
  }

  /**
   * Lowers the hold to the call's charge, standing until its spend row lands, or drops a call that
   * charged nothing. A charge that cannot replace the hold keeps it, and a store that cannot
   * answer in time leaves it to lapse: either way the hold stays conservative.
   */
  async finish({ priceUsd }: { priceUsd: number | undefined }): Promise<void> {
    clearInterval(this.#renewal);
    const isCharged = priceUsd !== undefined && priceUsd > 0;
    const { holds, organizationId, holdId } = this.deps;
    try {
      await this.#within(this.#queue);
      if (isCharged) {
        await this.#reserve(instantEvalJudgeSettledNanoUsdOf({ priceUsd }), "settled");
        return;
      }
      if (this.#isTouched) await this.#within(holds.release({ organizationId, holdId }));
    } catch (error) {
      this.#warn({ error, message: "Instant Evals could not settle a judge call's hold" });
    }
  }

  #priceOf(costNanoUsd: number): number {
    const { markup } = this.deps.pricing ?? INSTANT_EVAL_PRICING;
    return instantEvalJudgeHeldPriceNanoUsdOf({ costNanoUsd, markup });
  }

  async #add(nanoUsd: number): Promise<boolean> {
    const total = this.#heldNanoUsd + nanoUsd;
    this.#isTouched = true;
    const { isReserved, heldNanoUsd } = await this.#reserve(total, "in_flight");
    if (!isReserved) {
      this.#isRefused = true;
      this.#heldBesideNanoUsd = heldNanoUsd;
      return false;
    }
    this.#heldNanoUsd = total;
    this.#renewal ??= this.#renewEvery();
    return true;
  }

  /** Keeps a long call's hold alive: classifier retries and rate waits may outlast one lifetime. */
  #renewEvery(): ReturnType<typeof setInterval> {
    const renewal = setInterval(() => {
      this.#queue = this.#queue
        .then(() => this.#reserve(this.#heldNanoUsd, "unchecked"))
        .then(({ isReserved }) => {
          if (!isReserved) throw new Error("the hold store refused an unchecked renewal");
        })
        .catch((error: unknown) =>
          this.#warn({ error, message: "Instant Evals hold not renewed" }),
        );
    }, INSTANT_EVAL_JUDGE_HOLD_RENEW_MS);
    renewal.unref?.();
    return renewal;
  }

  /**
   * `in_flight` and `settled` check the room; `unchecked` renews or lowers an amount already
   * held, which is never refused because another call's hold has grown since.
   */
  #reserve(
    nanoUsd: number,
    phase: "in_flight" | "settled" | "unchecked",
  ): Promise<InstantEvalJudgeHoldOutcome> {
    const { holds, organizationId, holdId } = this.deps;
    const limitNanoUsd = phase === "unchecked" ? Number.MAX_SAFE_INTEGER : this.deps.limitNanoUsd;
    const ttlMs =
      phase === "settled" ? INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS : INSTANT_EVAL_JUDGE_HOLD_TTL_MS;
    return this.#within(holds.reserve({ organizationId, holdId, nanoUsd, limitNanoUsd, ttlMs }));
  }

  /** The store's answer, or a rejection once it has not come in time: never an endless wait. */
  #within<T>(answer: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the Instant Evals hold store did not answer in time")),
        INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS,
      );
    });
    return Promise.race([answer, late]).finally(() => clearTimeout(timer));
  }

  #warn({ error, message }: { error: unknown; message: string }): void {
    const { organizationId, holdId } = this.deps;
    this.deps.logger.warn({ error, organizationId, holdId }, message);
  }
}
