/**
 * The numbers of a free organization's judge call hold (ADR-174 decision 8, revised 2026-12-14):
 * how long it lives in the air, how long it stays once settled, its id and what it may add up to.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { INSTANT_EVAL_FREE_BUDGET_USD } from "@langwatch/instant-eval-judge-contract";

const INSTANT_EVAL_JUDGE_FREE_BUDGET_NANO_USD =
  BigInt(INSTANT_EVAL_FREE_BUDGET_USD) * 1_000_000_000n;

/**
 * A hold outlives its send: the classifier may retry one send for up to 10 minutes, every send
 * renews the hold, and the store drops a hold whose process died after this long.
 */
export const INSTANT_EVAL_JUDGE_HOLD_TTL_MS = 15 * 60 * 1000;

/** A call still out renews its hold this often, well inside the hold's lifetime. */
export const INSTANT_EVAL_JUDGE_HOLD_RENEW_MS = 5 * 60 * 1000;

/** How long a call waits on the hold store: then a send is not sent, or a hold is left to lapse. */
export const INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS = 5_000;

/**
 * A settled hold stands for the charge until the spend row counting it releases it; this lifetime
 * only bounds one whose row never lands (a priced fact that could not be appended), as a run's.
 */
export const INSTANT_EVAL_JUDGE_SETTLED_HOLD_TTL_MS = 24 * 60 * 60 * 1000;

/** The id prefix that tells a single call's hold from a run's or a query's in the shared store. */
export function instantEvalJudgeHoldIdOf({ mintedId }: { mintedId: string }): string {
  return `single:${mintedId}`;
}

/** The nano-USD a settled hold stands for: the price the call was charged, never negative. */
export function instantEvalJudgeSettledNanoUsdOf({ priceUsd }: { priceUsd: number }): number {
  return Math.max(0, Math.round(priceUsd * 1_000_000_000));
}

/** What a send's worst-case cost of ours may be charged: at the markup, up to a whole nano-USD. */
export function instantEvalJudgeHeldPriceNanoUsdOf({
  costNanoUsd,
  markup,
}: {
  costNanoUsd: number;
  markup: number;
}): number {
  return Math.ceil(Math.round(costNanoUsd * markup * 1_000) / 1_000);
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
