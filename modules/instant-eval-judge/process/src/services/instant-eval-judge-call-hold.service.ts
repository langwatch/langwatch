/**
 * A free organization's judge call holding its dollar (ADR-174 decision 8, revised 2026-12-14):
 * each send adds its worst-case price under one id in the runs' hold store, or is not sent.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { randomUUID } from "node:crypto";

import {
  INSTANT_EVAL_PRICING,
  InstantEvalFreeBudgetExhaustedError,
  type InstantEvalClassification,
  type InstantEvalJudgeCostCeiling,
  type InstantEvalPricing,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type {
  InstantEvalJudgeHoldOutcome,
  InstantEvalJudgeHoldRepository,
  InstantEvalJudgePosted,
} from "../repositories/instant-eval-judge-hold.repository.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import {
  instantEvalJudgeBudgetOf,
  instantEvalJudgeLimitNanoUsdOf,
  instantEvalJudgeMonthStartMsOf,
  instantEvalJudgeUsdOf,
} from "../rules/instant-eval-judge-budget.rules.ts";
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
import {
  instantEvalJudgeRefusalOf,
  type InstantEvalJudgeRefusal,
} from "../rules/instant-eval-judge-refusal.rules.ts";
import { instantEvalJudgeUnroutedWorstCaseNanoUsd } from "../rules/instant-eval-judge-route-cost.rules.ts";

type InstantEvalJudgeCallHoldDeps = Readonly<{
  holds: InstantEvalJudgeHoldRepository;
  organizationId: string;
  holdId: string;
  /** Its budget less what the organization had spent when the call was admitted. */
  limitNanoUsd: number;
  /** The monthly maximum staff set, in place of the dollar an organization has in total. */
  monthlyMaximumNanoUsd: bigint | undefined;
  /** The posted total read before that spend: every row landing after it counts in each reserve. */
  postedSince: InstantEvalJudgePosted | undefined;
  /** A worst-case cost of ours is held at the price it may be charged, at this markup. */
  pricing: InstantEvalPricing | undefined;
  logger: Pick<Logger, "warn" | "error">;
}>;

export class InstantEvalJudgeCallHoldService implements InstantEvalJudgeCostCeiling {
  #heldNanoUsd = 0;
  #heldBesideNanoUsd = 0;
  #isRefused = false;
  #isUnavailable = false;
  #isTouched = false;
  #isFinished = false;
  #queue: Promise<unknown> = Promise.resolve();
  #renewal: ReturnType<typeof setInterval> | undefined;

  private constructor(private readonly deps: InstantEvalJudgeCallHoldDeps) {}

  /** One call's hold on what is left after `spentNanoUsd`, under a fresh hold id. */
  static create({
    spentNanoUsd,
    posted,
    mintHoldId = randomUUID,
    pricing,
    monthlyMaximumNanoUsd,
    ...deps
  }: Pick<InstantEvalJudgeCallHoldDeps, "holds" | "organizationId" | "logger"> & {
    spentNanoUsd: bigint;
    monthlyMaximumNanoUsd?: bigint | undefined;
    /** The posted total read before `spentNanoUsd`; absent counts no row landing later. */
    posted?: InstantEvalJudgePosted | undefined;
    /** Its own id source, so a hold never takes a spend request id. */
    mintHoldId?: () => string;
    pricing?: InstantEvalPricing;
  }): InstantEvalJudgeCallHoldService {
    return new InstantEvalJudgeCallHoldService({
      ...deps,
      holdId: instantEvalJudgeHoldIdOf({ mintedId: mintHoldId() }),
      limitNanoUsd: instantEvalJudgeHoldLimitNanoUsd({ spentNanoUsd, monthlyMaximumNanoUsd }),
      monthlyMaximumNanoUsd,
      postedSince: posted,
      pricing,
    });
  }

  /**
   * The organization's budget at admission; only the judge call reads the usage-billing copy. The
   * posted total is read before the spend, so a row landing between the two counts twice, never
   * none; a capped organization whose posted total cannot be read is not admitted.
   */
  static async budgetOf({
    repositories: { usageBilling, spend, holds },
    organizationId,
    now = nowInstant(),
  }: {
    repositories: Pick<InstantEvalJudgeRepositories, "usageBilling" | "spend" | "holds">;
    organizationId: string;
    now?: Instant | undefined;
  }): Promise<{
    budget: ReturnType<typeof instantEvalJudgeBudgetOf>;
    spentNanoUsd: bigint;
    posted: InstantEvalJudgePosted | undefined;
    monthlyMaximumNanoUsd?: bigint | undefined;
  }> {
    const billing = await usageBilling.getUsageBilling({ organizationId });
    const usageBilled = billing.outcome === "folded" && billing.fact.usageBilled;
    // A usage-billed organization holds nothing, so it never waits on the hold store.
    if (usageBilled) {
      const uncapped = instantEvalJudgeBudgetOf({ usageBilled, spentNanoUsd: 0n });
      return { budget: uncapped, spentNanoUsd: 0n, posted: undefined };
    }
    const reading = await withinStoreWait(holds.getPosted({ organizationId }))
      .then((posted) => ({ isRead: true as const, posted }))
      .catch((error: unknown) => ({ isRead: false as const, error }));
    const { monthlyMaximumNanoUsd } = await usageBilling.getMonthlyMaximum({ organizationId });
    const total = await InstantEvalJudgeCallHoldService.spentOf({
      spend,
      organizationId,
      isMonthly: monthlyMaximumNanoUsd !== undefined,
      now,
    });
    const spentNanoUsd = total.spendNanoUsd;
    const budget = instantEvalJudgeBudgetOf({ usageBilled, spentNanoUsd, monthlyMaximumNanoUsd });
    if (budget.outcome === "within" && !reading.isRead) {
      throw new Error("Instant Evals could not hold the free budget", { cause: reading.error });
    }
    const posted = reading.isRead ? reading.posted : undefined;
    return { budget, spentNanoUsd, posted, monthlyMaximumNanoUsd };
  }

  /** What a budget counts as spent: this UTC month under a monthly maximum, else everything. */
  static spentOf({
    spend,
    organizationId,
    isMonthly,
    now,
  }: {
    spend: InstantEvalJudgeRepositories["spend"];
    organizationId: string;
    isMonthly: boolean;
    now: Instant;
  }): Promise<{ spendNanoUsd: bigint }> {
    if (!isMonthly) return spend.getTotal({ organizationId });
    return spend.getTotal({ organizationId, sinceMs: instantEvalJudgeMonthStartMsOf({ now }) });
  }

  /** A landed spend row posted and its hold dropped, or a rejection once the store is late. */
  static post({
    holds,
    ...row
  }: {
    holds: InstantEvalJudgeHoldRepository;
    organizationId: string;
    nanoUsd: number;
    holdId?: string | undefined;
  }): Promise<void> {
    return withinStoreWait(holds.post(row));
  }

  /** The hold's id, which the call's priced fact carries so its spend row releases it. */
  get id(): string {
    return this.deps.holdId;
  }

  /** Whether a send was refused for want of room: a call that then billed nothing is refused. */
  get isRefused(): boolean {
    return this.#isRefused;
  }

  /** Whether the store could not answer a send's hold in time: that send was not sent. */
  get isUnavailable(): boolean {
    return this.#isUnavailable;
  }

  /**
   * A call nothing could be sent for: refused as exhausted when the dollar had no room, failed as
   * not answered when the store could not answer, so an outage never reads as a spent budget.
   */
  refusal({ spentNanoUsd }: { spentNanoUsd: bigint }): InstantEvalJudgeRefusal {
    if (this.#isUnavailable) throw new Error("Instant Evals could not hold the free budget");
    const { monthlyMaximumNanoUsd } = this.deps;
    return InstantEvalJudgeCallHoldService.exhausted({ spentNanoUsd, monthlyMaximumNanoUsd });
  }

  /** The spent budget's refusal, naming the free budget or the monthly maximum. */
  static exhausted({
    spentNanoUsd,
    monthlyMaximumNanoUsd,
  }: {
    spentNanoUsd: bigint;
    monthlyMaximumNanoUsd?: bigint | undefined;
  }): InstantEvalJudgeRefusal {
    const isMonthly = monthlyMaximumNanoUsd !== undefined;
    const budgetUsd = instantEvalJudgeUsdOf({
      nanoUsd: instantEvalJudgeLimitNanoUsdOf({ monthlyMaximumNanoUsd }),
    });
    const spentUsd = instantEvalJudgeUsdOf({ nanoUsd: spentNanoUsd });
    const { message } = new InstantEvalFreeBudgetExhaustedError({ spentUsd, budgetUsd, isMonthly });
    return instantEvalJudgeRefusalOf({
      code: "instant_eval_free_budget_exhausted",
      message,
      monthlyMaximumUsd: isMonthly ? budgetUsd : undefined,
    });
  }

  /** What the organization's other live holds came to when a send was last refused. */
  get heldBesideNanoUsd(): number {
    return this.#heldBesideNanoUsd;
  }

  /**
   * Adds a send's worst case (our cost) beside every other live hold, atomically; false when it
   * does not fit or the store cannot answer in time, so no send goes out unheld. Rejects on the
   * stop, giving back a hold the store granted while the caller stopped.
   */
  async hold(costNanoUsd: number, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    const isHeld = await this.#holdQueued(costNanoUsd);
    if (signal?.aborted) {
      if (isHeld) this.settle({ heldNanoUsd: costNanoUsd, costNanoUsd: 0 });
      signal.throwIfAborted();
    }
    return isHeld;
  }

  /** Lowers the hold by what a send was held past its cost; a store that fails keeps it higher. */
  settle({ heldNanoUsd, costNanoUsd }: { heldNanoUsd: number; costNanoUsd: number }): void {
    const freed = this.#priceOf(heldNanoUsd) - this.#priceOf(costNanoUsd);
    // Once finished, the hold is the charge or the spend row's to release: nothing rewrites it.
    if (!(freed > 0) || this.#isFinished) return;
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
        // The caller's ceiling gives its hold back when this one refuses or stops.
        const giveBack = () => ceiling.settle({ heldNanoUsd: nanoUsd, costNanoUsd: 0 });
        const isHeld = await this.hold(nanoUsd, signal).catch((error: unknown) => {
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
   * Sets the hold to the call's charge, standing until its spend row releases it, or drops a call
   * that charged nothing; called before the priced fact is sent, and only once. A store that
   * cannot answer in time leaves the hold as it was, to be released by the row or to lapse.
   */
  async finish({ priceUsd }: { priceUsd: number | undefined }): Promise<void> {
    if (this.#isFinished) return;
    this.#isFinished = true;
    clearInterval(this.#renewal);
    const isCharged = priceUsd !== undefined && priceUsd > 0;
    const { holds, organizationId, holdId } = this.deps;
    try {
      await this.#within(this.#queue);
      clearInterval(this.#renewal);
      if (isCharged) {
        const chargedNanoUsd = instantEvalJudgeSettledNanoUsdOf({ priceUsd });
        this.#logOverage({ chargedNanoUsd });
        await this.#reserve(chargedNanoUsd, "settled");
        return;
      }
      if (this.#isTouched) await this.#within(holds.release({ organizationId, holdId }));
    } catch (error) {
      this.#warn({ error, message: "Instant Evals could not settle a judge call's hold" });
    }
  }

  #holdQueued(costNanoUsd: number): Promise<boolean> {
    if (!Number.isFinite(costNanoUsd) || costNanoUsd < 0 || this.#isFinished) {
      this.#isRefused = true;
      return Promise.resolve(false);
    }
    const nanoUsd = this.#priceOf(costNanoUsd);
    // A store that did not answer once is not waited on again in the same call, queued sends too.
    const turn = this.#queue
      .then(() => (this.#isUnavailable || this.#isFinished ? false : this.#add(nanoUsd)))
      .catch((error: unknown) => {
        this.#isUnavailable = true;
        this.#warn({ error, message: "Instant Evals could not hold a send; it is not sent" });
        return false;
      });
    this.#queue = turn.catch(() => undefined);
    return turn;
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
    // Finished while the store answered: finish, queued behind this, settles or releases it.
    if (this.#isFinished) return false;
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
   * `in_flight` checks the room, rows posted since admission included; `unchecked` renews or
   * lowers an amount already held, and `settled` stands for a charge already incurred: neither
   * is ever refused because another call's hold has grown since.
   */
  #reserve(
    nanoUsd: number,
    phase: "in_flight" | "settled" | "unchecked",
  ): Promise<InstantEvalJudgeHoldOutcome> {
    const { holds, organizationId, holdId } = this.deps;
    const isChecked = phase === "in_flight";
    const ttlMs =
      phase === "settled" ? INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS : INSTANT_EVAL_JUDGE_HOLD_TTL_MS;
    return this.#within(
      holds.reserve({
        organizationId,
        holdId,
        nanoUsd,
        ttlMs,
        limitNanoUsd: isChecked ? this.deps.limitNanoUsd : Number.MAX_SAFE_INTEGER,
        // A settle arriving after the spend row released the hold never brings it back.
        ...(phase === "settled" ? { isHeldOnly: true } : {}),
        ...(isChecked ? { postedSince: this.deps.postedSince } : {}),
      }),
    );
  }

  #within<T>(answer: Promise<T>): Promise<T> {
    return withinStoreWait(answer);
  }

  /** A charge past what the call held still stands in full; the overshoot is logged (ADR-174 8). */
  #logOverage({ chargedNanoUsd }: { chargedNanoUsd: number }): void {
    if (chargedNanoUsd <= this.#heldNanoUsd) return;
    const { organizationId, holdId } = this.deps;
    this.deps.logger.error(
      { organizationId, holdId, heldNanoUsd: this.#heldNanoUsd, chargedNanoUsd },
      "Instant Evals call was charged past its hold; the charge stands in full",
    );
  }

  #warn({ error, message }: { error: unknown; message: string }): void {
    const { organizationId, holdId } = this.deps;
    this.deps.logger.warn({ error, organizationId, holdId }, message);
  }
}

/** The store's answer, or a rejection once it has not come in time: never an endless wait. */
function withinStoreWait<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("the Instant Evals hold store did not answer in time")),
      INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS,
    );
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}
