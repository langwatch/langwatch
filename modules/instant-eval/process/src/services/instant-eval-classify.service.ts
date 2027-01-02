/**
 * One classification asked for on its own, outside any run: the search bar
 * routing a sentence. Counted, never metered — a question of a few hundred
 * tokens per Enter is below the spend spine's noise floor (ADR-144).
 * @see modules/instant-eval/specs/classifier.feature
 */

import {
  type InstantEvalClassifierLimits,
  type InstantEvalJudgement,
  type InstantEvalLateSpend,
  instantEvalPriceUsd,
  type InstantEvalQuestion,
  instantEvalSpentCostUsd,
  pickInstantEvalJudgementRoutedSpend,
} from "@langwatch/instant-eval-judge-contract";

import type { InstantEvalJudgeChannel } from "../channels/instant-eval-judging.channel.ts";

export class InstantEvalClassifyService {
  private constructor(private readonly judge: InstantEvalJudgeChannel) {}

  static create({ judge }: { judge: InstantEvalJudgeChannel }): InstantEvalClassifyService {
    return new InstantEvalClassifyService(judge);
  }

  /**
   * Skips rather than refuses when the judge is unusable, so the caller falls
   * back to its own route instead of failing the read that carries it.
   */
  async classify({
    projectId,
    organizationId,
    text,
    questions,
    signal,
    onLateSpend,
    isSmartSearch,
  }: {
    projectId: string;
    organizationId?: string;
    text: string;
    questions: readonly InstantEvalQuestion[];
    signal?: AbortSignal;
    onLateSpend?: (spend: InstantEvalLateSpend) => void;
    isSmartSearch?: boolean;
  }): Promise<InstantEvalJudgement> {
    const asked = {
      projectId,
      text,
      questions,
      ...(organizationId ? { organizationId } : {}),
      ...(onLateSpend ? { onLateSpend } : {}),
      ...(isSmartSearch ? { isSmartSearch } : {}),
    };
    return this.judge.classify(asked, signal);
  }

  /** Priced at this judge's own rate, or at its summed cost when the judgement was routed. */
  priceOf({ inputTokens, costNanoUsd }: { inputTokens: number; costNanoUsd?: number }): {
    costUsd: number;
    priceUsd: number;
  } {
    const costUsd = instantEvalSpentCostUsd({
      inputTokens,
      ...pickInstantEvalJudgementRoutedSpend({ inputTokens, costNanoUsd }),
      pricing: this.judge.pricing,
    });

    return { costUsd, priceUsd: instantEvalPriceUsd({ costUsd, pricing: this.judge.pricing }) };
  }

  /** The limits this judge publishes, which a query judged through it is trimmed to. */
  getJudgeLimits(): InstantEvalClassifierLimits {
    return this.judge.limits;
  }
}
