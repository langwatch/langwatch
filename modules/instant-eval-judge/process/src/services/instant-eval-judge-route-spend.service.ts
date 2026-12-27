/**
 * What one routed run has paid so far: each send's tokens and cost, billed as it answers.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  isInstantEvalSpendBillable,
  type InstantEvalJudgeRoutePricing,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import {
  instantEvalJudgeSpendAfterCall,
  type InstantEvalJudgeSpend,
} from "../rules/instant-eval-judge-route-cost.rules.ts";
import type { InstantEvalJudgeSendSpend } from "./instant-eval-judge-backend-send.service.ts";

type InstantEvalJudgeRouteSpendInput = Readonly<{
  pricing: InstantEvalJudgeRoutePricing;
  logger: Pick<Logger, "error">;
  flag: (flag: string) => void;
}>;

export class InstantEvalJudgeRouteSpendService {
  private spend: InstantEvalJudgeSpend = { inputTokens: 0, outputTokens: 0, costNanoUsd: 0 };
  private late: Readonly<{ mayStillBeCharged?: true }> = {};

  private constructor(private readonly input: InstantEvalJudgeRouteSpendInput) {}

  static create(input: InstantEvalJudgeRouteSpendInput): InstantEvalJudgeRouteSpendService {
    return new InstantEvalJudgeRouteSpendService(input);
  }

  /** Bills one send into the run's spend and answers what it cost us. */
  bill({
    backend,
    inputTokens,
    outputTokens,
    mayStillBeCharged,
  }: InstantEvalJudgeSendSpend): number {
    if (mayStillBeCharged) this.late = { mayStillBeCharged };
    const { pricing, logger, flag } = this.input;
    const { spend } = this;
    const after = instantEvalJudgeSpendAfterCall({
      spend,
      backend,
      inputTokens,
      outputTokens,
      pricing,
    });
    this.spend = after.spend;
    if (!after.isUnpriced) return after.spend.costNanoUsd - spend.costNanoUsd;
    flag(`unpriced:${backend}`);
    // Boot refuses a table with an unpriced reachable backend, so this is a bug, not a deploy slip.
    logger.error({ backend }, "Instant Evals router called a backend with no configured price");
    return 0;
  }

  /** What was billed, and whether a send given up on may still be. */
  spent(): InstantEvalJudgeSpend & Readonly<{ mayStillBeCharged?: true }> {
    return { ...this.spend, ...this.late };
  }

  /** Whether a leg billed anything, input tokens or a cost for output alone. */
  isPaid(): boolean {
    return isInstantEvalSpendBillable(this.spend);
  }
}
