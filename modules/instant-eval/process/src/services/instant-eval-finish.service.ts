/**
 * What a run cost, recorded once, whatever ended it. A recorder that fails is
 * raised: the finish intent retries onto the same request id. A recorded run's
 * hold is released by the judge's spend row (ADR-174 decision 8).
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */

import type { InstantEvalOutcome } from "@langwatch/instant-eval-contract";
import type { InstantEvalPricing } from "@langwatch/instant-eval-judge-contract";
import {
  instantEvalPriceUsd,
  isInstantEvalSpendBillable,
  pickInstantEvalRoutedSpend,
  instantEvalSpentCostUsd,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type { InstantEvalSpend } from "../eventing/instant-eval-processing.intent.ts";
import type { InstantEvalFreeBudgetService } from "./instant-eval-free-budget.service.ts";
import type { InstantEvalJudgedSpendService } from "./instant-eval-judged-spend.service.ts";

const logger = createLogger("langwatch:instant-eval:finish");

export class InstantEvalFinishService {
  private readonly spend: Pick<InstantEvalJudgedSpendService, "recordSpend">;
  private readonly budget: Pick<InstantEvalFreeBudgetService, "release" | "forgetSpent">;
  private readonly pricing: InstantEvalPricing;
  private readonly now: () => Instant;

  private constructor(options: {
    spend: Pick<InstantEvalJudgedSpendService, "recordSpend">;
    budget: Pick<InstantEvalFreeBudgetService, "release" | "forgetSpent">;
    pricing: InstantEvalPricing;
    now: () => Instant;
  }) {
    this.spend = options.spend;
    this.budget = options.budget;
    this.pricing = options.pricing;
    this.now = options.now;
  }

  static create({
    spend,
    budget,
    pricing,
    now = nowInstant,
  }: {
    spend: Pick<InstantEvalJudgedSpendService, "recordSpend">;
    budget: Pick<InstantEvalFreeBudgetService, "release" | "forgetSpent">;
    /** The judge's own published rates, which are what the run is priced at. */
    pricing: InstantEvalPricing;
    now?: () => Instant;
  }): InstantEvalFinishService {
    return new InstantEvalFinishService({ spend, budget, pricing, now });
  }

  async finish({
    runId,
    projectId,
    outcome,
    inputTokens,
    outputTokens = 0,
    requests,
    costNanoUsd = 0,
    routedInputTokens = 0,
  }: {
    runId: string;
    projectId: string;
    outcome: InstantEvalOutcome;
    inputTokens: number;
    /** Output tokens the run's judgements reported: stored on the row, never priced. */
    outputTokens?: number;
    requests: number;
    /** A routed run's summed cost, and the input tokens it covers; none prices the tokens. */
    costNanoUsd?: number;
    routedInputTokens?: number;
  }): Promise<InstantEvalSpend> {
    const { costUsd, priceUsd } = this.#spendOf({ inputTokens, costNanoUsd, routedInputTokens });

    // A run that judged no row records no spend: a record of zero is one a
    // customer has to read and dismiss. A routed cost with no input tokens is billed.
    if (isInstantEvalSpendBillable({ inputTokens, costNanoUsd })) {
      // The hold stands until the judge's spend row counts the run, which releases it.
      await this.spend.recordSpend({
        projectId,
        runId,
        inputTokens,
        ...(outputTokens > 0 ? { outputTokens } : {}),
        requests,
        ...pickInstantEvalRoutedSpend({ costNanoUsd, routedInputTokens }),
        holdId: runId,
        occurredAt: this.now(),
      });
      logger.debug(
        { projectId, runId, outcome, costUsd, priceUsd },
        "Instant Eval run spend recorded",
      );
      await this.budget.forgetSpent({ projectId });
      return { costUsd, priceUsd };
    }

    // Nothing to record, so nothing will release the hold but this.
    await this.budget.release({ projectId, reservationId: runId });

    return { costUsd, priceUsd };
  }

  /**
   * A routed page that reported after the run finished, which the finish did not count: billed on
   * a spend row of its own beside the run's, priced as the finish prices. Its hold went with the
   * finish, so there is none to release. Raised when it cannot be recorded, so the intent retries.
   */
  async billLatePage({
    runId,
    projectId,
    page,
    inputTokens,
    outputTokens = 0,
    requests,
    costNanoUsd,
    routedInputTokens,
  }: {
    runId: string;
    projectId: string;
    page: number;
    inputTokens: number;
    outputTokens?: number;
    requests: number;
    costNanoUsd: number;
    routedInputTokens: number;
  }): Promise<InstantEvalSpend> {
    const spend = this.#spendOf({ inputTokens, costNanoUsd, routedInputTokens });
    if (isInstantEvalSpendBillable({ inputTokens, costNanoUsd })) {
      await this.spend.recordSpend({
        projectId,
        runId,
        latePage: page,
        inputTokens,
        ...(outputTokens > 0 ? { outputTokens } : {}),
        requests,
        ...pickInstantEvalRoutedSpend({ costNanoUsd, routedInputTokens }),
        occurredAt: this.now(),
      });
      logger.debug({ projectId, runId, page, ...spend }, "Instant Eval late page spend recorded");
    }

    return spend;
  }

  #spendOf({
    inputTokens,
    costNanoUsd,
    routedInputTokens,
  }: {
    inputTokens: number;
    costNanoUsd: number;
    routedInputTokens: number;
  }): InstantEvalSpend {
    const { pricing } = this;
    const costUsd = instantEvalSpentCostUsd({
      inputTokens,
      costNanoUsd,
      routedInputTokens,
      pricing,
    });

    return { costUsd, priceUsd: instantEvalPriceUsd({ costUsd, pricing }) };
  }
}
