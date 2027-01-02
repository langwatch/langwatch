/**
 * The judge's budget check in integer nano-USD (ADR-174 decisions 8, 12): a usage-billed
 * organization has no cap; others stop at a dollar in total, or at staff's monthly maximum.
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { INSTANT_EVAL_FREE_BUDGET_USD } from "@langwatch/instant-eval-judge-contract";
import type { Instant } from "@langwatch/time";

const NANO_USD_PER_USD = 1_000_000_000n;

const INSTANT_EVAL_JUDGE_FREE_BUDGET_NANO_USD =
  BigInt(INSTANT_EVAL_FREE_BUDGET_USD) * NANO_USD_PER_USD;

/** Whether a judge call may classify, and what was spent when it may not. */
type InstantEvalJudgeBudget =
  | Readonly<{ outcome: "uncapped" }>
  | Readonly<{ outcome: "within" }>
  | Readonly<{ outcome: "exhausted"; spentUsd: number }>;

/** What bounds an organization: the monthly maximum staff set, else the dollar it has in total. */
export function instantEvalJudgeLimitNanoUsdOf({
  monthlyMaximumNanoUsd,
}: {
  monthlyMaximumNanoUsd: bigint | undefined;
}): bigint {
  return monthlyMaximumNanoUsd ?? INSTANT_EVAL_JUDGE_FREE_BUDGET_NANO_USD;
}

/** The first moment of the UTC month a monthly maximum counts from. */
export function instantEvalJudgeMonthStartMsOf({ now }: { now: Instant }): number {
  return now.toZonedDateTimeISO("UTC").with({ day: 1 }).startOfDay().epochMilliseconds;
}

export function instantEvalJudgeUsdOf({ nanoUsd }: { nanoUsd: bigint }): number {
  return Number(nanoUsd) / Number(NANO_USD_PER_USD);
}

export function instantEvalJudgeNanoUsdOf({ usd }: { usd: number }): bigint {
  return BigInt(Math.round(usd * Number(NANO_USD_PER_USD)));
}

/** A call is admitted strictly under its limit, then holds its worst case in what is left. */
export function instantEvalJudgeBudgetOf({
  usageBilled,
  spentNanoUsd,
  monthlyMaximumNanoUsd,
}: {
  usageBilled: boolean;
  spentNanoUsd: bigint;
  monthlyMaximumNanoUsd?: bigint | undefined;
}): InstantEvalJudgeBudget {
  if (usageBilled) return { outcome: "uncapped" };
  const limitNanoUsd = instantEvalJudgeLimitNanoUsdOf({ monthlyMaximumNanoUsd });
  if (spentNanoUsd < limitNanoUsd) return { outcome: "within" };
  return { outcome: "exhausted", spentUsd: instantEvalJudgeUsdOf({ nanoUsd: spentNanoUsd }) };
}
