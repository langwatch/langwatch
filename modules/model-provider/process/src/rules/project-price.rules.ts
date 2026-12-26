/**
 * The ledger price of a call on the customer's own provider account whose model a project cost
 * rule matches: the run's own price for the same quantities, so a cap and the screen agree.
 * Spec: modules/model-provider/specs/model-provider-platform-spend.feature
 */
import {
  type GatewayProviderUsage,
  NANO_USD_PER_USD,
  PROJECT_COST_RULE_RATE_VERSION,
} from "@langwatch/gateway-contract";
import {
  findMatchingModelCost,
  getStaticModelCostRates,
  type ModelCostRate,
} from "@langwatch/model-provider-contract";

import { judgeCostAtRatesOf } from "./judge-structured.rules.ts";
import type { ChatCallQuantities } from "./vercel-provider-usage.rules.ts";

/** The project's price for one call; none when no rule matches or it prices the call below 0. */
export function projectPriceOf({
  model,
  quantities,
  projectRates,
}: {
  model: string;
  quantities: ChatCallQuantities;
  projectRates: readonly ModelCostRate[];
}): GatewayProviderUsage["projectPrice"] {
  if (findMatchingModelCost(model, projectRates).length === 0) return undefined;
  const cost = judgeCostAtRatesOf({
    model,
    usage: {
      inputTokens: quantities.input_tokens + quantities.input_audio_tokens,
      cacheReadInputTokens: quantities.cache_read_input_tokens,
      cacheWriteInputTokens: quantities.cache_creation_input_tokens,
      outputTokens: quantities.output_tokens,
      reasoningTokens: quantities.reasoning_tokens,
    },
    inputAudioTokens: quantities.input_audio_tokens,
    cacheWrite1hTokens: quantities.cache_creation_1h_tokens,
    projectRates,
    catalogueRates: getStaticModelCostRates(),
  });
  if (!cost.priced || cost.usd < 0) return undefined;
  return {
    costNanoUsd: Math.round(cost.usd * NANO_USD_PER_USD),
    rateVersion: PROJECT_COST_RULE_RATE_VERSION,
  };
}
