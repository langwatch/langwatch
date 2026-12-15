/**
 * Holds a routed run to the maximum its caller confirmed (ADR-190 decision 14): the data may have
 * grown since the estimate, so the fresh ceiling is lowered to the one that maximum pays for.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import { InstantEvalQueryInvalidError } from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_PRICING,
  instantEvalPriceUsd,
  NANO_USD_PER_USD,
} from "@langwatch/instant-eval-judge-contract";

/**
 * Refuses a run that has no ceiling, or no room left for it: estimated again, it shows what it
 * costs now. The free budget itself may have room, so this never says it is used up.
 */
export function refuseUnheldMaximum(): never {
  throw new InstantEvalQueryInvalidError({
    reason:
      "This run can no longer be held to the maximum you confirmed, so it was not started. Estimate it again to see what it costs now.",
    fields: ["confirmedMaxPriceUsd"],
  });
}

/**
 * The estimate a confirmed run is created with, at the smaller ceiling. One with no ceiling to
 * lower, or confirmed at less than any call costs, is refused, never run past what was confirmed.
 */
export function instantEvalHeldToConfirmedMaximum<
  Estimate extends { costUsd: number; priceUsd: number; routedCeilingNanoUsd?: number },
>({
  estimate,
  confirmedMaxPriceUsd,
}: {
  estimate: Estimate | undefined;
  confirmedMaxPriceUsd: number;
}): Estimate {
  if (estimate?.routedCeilingNanoUsd === undefined) {
    refuseUnheldMaximum();
  }
  const confirmedNanoUsd = Math.floor(
    (confirmedMaxPriceUsd * NANO_USD_PER_USD) / INSTANT_EVAL_PRICING.markup,
  );
  if (confirmedNanoUsd < 1) {
    throw new InstantEvalQueryInvalidError({
      reason: "The maximum you confirmed is too small to pay for any call.",
      fields: ["confirmedMaxPriceUsd"],
    });
  }
  if (estimate.routedCeilingNanoUsd <= confirmedNanoUsd) return estimate;
  const costUsd = confirmedNanoUsd / NANO_USD_PER_USD;
  return {
    ...estimate,
    routedCeilingNanoUsd: confirmedNanoUsd,
    costUsd,
    priceUsd: instantEvalPriceUsd({ costUsd }),
  };
}
