/**
 * The numbers of a routed single call's hold (ADR-190 decision 14): how long it lives in the
 * air, how long it stays once settled, and the id it is taken under.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import { INSTANT_EVAL_FREE_BUDGET_USD } from "@langwatch/instant-eval-judge-contract";

const INSTANT_EVAL_JUDGE_FREE_BUDGET_NANO_USD =
  BigInt(INSTANT_EVAL_FREE_BUDGET_USD) * 1_000_000_000n;

/**
 * A hold outlives its call by a margin: the models door stops a call at 75 s, and the store drops
 * a hold whose process died without releasing it after this long.
 */
export const INSTANT_EVAL_JUDGE_HOLD_TTL_MS = 3 * 60 * 1000;

/**
 * A settled hold keeps standing for the real charge until the spend row has had time to reach the
 * budget read; after that the spend counts and the hold is gone.
 */
export const INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS = 5 * 60 * 1000;

/** The id prefix that tells a single call's hold from a run's or a query's in the shared store. */
export function instantEvalJudgeHoldIdOf({ mintedId }: { mintedId: string }): string {
  return `single:${mintedId}`;
}

/** The nano-USD a settled hold stands for: the price the call was charged, never negative. */
export function instantEvalJudgeSettledNanoUsdOf({ priceUsd }: { priceUsd: number }): number {
  return Math.max(0, Math.round(priceUsd * 1_000_000_000));
}

/** What the holds of one organization may add up to: the dollar less what is already spent. */
export function instantEvalJudgeHoldLimitNanoUsd({
  spentNanoUsd,
}: {
  spentNanoUsd: bigint;
}): number {
  const room = INSTANT_EVAL_JUDGE_FREE_BUDGET_NANO_USD - spentNanoUsd;
  return room > 0n ? Number(room) : 0;
}
