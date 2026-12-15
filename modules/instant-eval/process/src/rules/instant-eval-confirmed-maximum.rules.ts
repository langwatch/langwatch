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
 * The estimate a confirmed run is created with, at the smaller ceiling. One with no ceiling to
 * lower is refused, never run past what was confirmed.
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
    throw new InstantEvalQueryInvalidError({
      reason:
        "This run can no longer be held to the maximum you confirmed, so it was not started. Estimate it again to see what it costs now.",
      fields: ["confirmedMaxPriceUsd"],
    });
  }
  const confirmedNanoUsd = Math.floor(
    (confirmedMaxPriceUsd * NANO_USD_PER_USD) / INSTANT_EVAL_PRICING.markup,
  );
  if (estimate.routedCeilingNanoUsd <= confirmedNanoUsd) return estimate;
  // A ceiling is at least a nano-USD, which no send fits under.
  const routedCeilingNanoUsd = Math.max(1, confirmedNanoUsd);
  const costUsd = routedCeilingNanoUsd / NANO_USD_PER_USD;
  return { ...estimate, routedCeilingNanoUsd, costUsd, priceUsd: instantEvalPriceUsd({ costUsd }) };
}
