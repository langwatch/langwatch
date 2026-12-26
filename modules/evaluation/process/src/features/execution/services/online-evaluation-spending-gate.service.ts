import type { TopicWindowSignal } from "@langwatch/topic-contract";

import type { TestCallCost } from "../../../rules/online-evaluation-test-spending.rules.ts";

/** Why a call was not started. */
export type SpendingRefusal = "limit" | "closed" | "out_of_time";

/** What the calls of one request came to. */
export type SpendingTotals = Readonly<{
  /** Null when calls ran and none of their costs could be read. */
  totalCostUsd: number | null;
  judgeCalls: number;
  unknownCostCalls: number;
  stoppedAtLimit: boolean;
  hasLateCosts: boolean;
}>;

type Room = "start" | "wait" | "full";

/** Rounding of summed amounts, far below any price. */
const ROUNDING_USD = 1e-9;

/**
 * Lets the judge calls of one test over an API key start while its spending limit has room for
 * them. A call counts at the highest price seen, or the estimate, from its start; with no price
 * the first runs alone to show one. Calls whose cost cannot be read are never held back.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
export class OnlineEvaluationSpendingGate {
  /** `limitUsd` null never holds a call; `closed` ends when the caller hangs up. */
  static create(options: {
    limitUsd: number | null;
    costPerCallUsd: number | null;
    closed?: AbortSignal | undefined;
  }): OnlineEvaluationSpendingGate {
    return new OnlineEvaluationSpendingGate(options);
  }

  private priceUsd: number | null;
  private spentUsd = 0;
  /** What calls with no readable cost are taken to have cost, against the limit only. */
  private assumedUsd = 0;
  private started = 0;
  private running = 0;
  private known = 0;
  private unknown = 0;
  private wasFull = false;
  private waiting: (() => void)[] = [];

  private constructor(
    private readonly options: {
      limitUsd: number | null;
      costPerCallUsd: number | null;
      closed?: AbortSignal | undefined;
    },
  ) {
    this.priceUsd = options.costPerCallUsd;
    options.closed?.addEventListener("abort", () => this.wake(), { once: true });
  }

  /** The call's result, or what `refused` answers for a call that was not started. */
  async run<Result>({
    call,
    costOf,
    refused,
    deadline,
  }: {
    call: () => Promise<Result>;
    costOf: (result: Result) => TestCallCost;
    refused: (reason: SpendingRefusal) => Result;
    deadline?: TopicWindowSignal | undefined;
  }): Promise<Result> {
    const refusal = await this.turn(deadline);
    if (refusal !== null) return refused(refusal);
    let cost: TestCallCost = { kind: "unknown" };
    try {
      const result = await call();
      cost = costOf(result);
      return result;
    } finally {
      this.settle(cost);
    }
  }

  totals(): SpendingTotals {
    const isUnread = this.unknown > 0 && this.known === 0;
    return {
      totalCostUsd: isUnread ? null : this.spentUsd,
      judgeCalls: this.started,
      unknownCostCalls: this.unknown,
      stoppedAtLimit: this.wasFull,
      hasLateCosts: this.running > 0,
    };
  }

  /** Waits for room; null once the call counts as running. */
  private async turn(deadline: TopicWindowSignal | undefined): Promise<SpendingRefusal | null> {
    const { closed } = this.options;
    while (!closed?.aborted && !deadline?.aborted) {
      const room = this.room();
      if (room === "full") {
        this.wasFull = true;
        return "limit";
      }
      if (room === "start") {
        this.started += 1;
        this.running += 1;
        return null;
      }
      await this.change(deadline);
    }
    return closed?.aborted ? "closed" : "out_of_time";
  }

  private room(): Room {
    const { limitUsd } = this.options;
    if (limitUsd === null) return "start";
    const usedUsd = this.spentUsd + this.assumedUsd;
    if (usedUsd >= limitUsd - ROUNDING_USD) return "full";
    if (this.priceUsd === null) {
      return this.unknown > 0 || this.running === 0 ? "start" : "wait";
    }
    const withThisUsd = usedUsd + (this.running + 1) * this.priceUsd;
    if (withThisUsd <= limitUsd + ROUNDING_USD) return "start";
    return this.running > 0 ? "wait" : "full";
  }

  private settle(cost: TestCallCost): void {
    this.running -= 1;
    if (cost.kind === "known") {
      this.known += 1;
      this.spentUsd += cost.usd;
      this.priceUsd = Math.max(this.priceUsd ?? 0, cost.usd);
    }
    // Without a limit the evaluator costs nothing, so a cost it does not answer is no gap.
    if (cost.kind === "unknown" && this.options.limitUsd !== null) {
      this.unknown += 1;
      this.assumedUsd += this.priceUsd ?? 0;
    }
    this.wake();
  }

  /** Settles once a call ends, the caller hangs up or the deadline passes. */
  private change(deadline: TopicWindowSignal | undefined): Promise<void> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      deadline?.addEventListener("abort", () => resolve(), { once: true });
    });
  }

  private wake(): void {
    const { waiting } = this;
    this.waiting = [];
    for (const resolve of waiting) resolve();
  }
}
