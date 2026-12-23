/**
 * The ledger price of a call on the customer's own provider account whose model a project cost
 * rule matches: the run's own price for the same quantities, so a cap and the screen agree.
 * Spec: modules/model-provider/specs/model-provider-platform-spend.feature
 */
import { type GatewayProviderUsage, NANO_USD_PER_USD } from "@langwatch/gateway-contract";
import {
  findMatchingModelCost,
  getStaticModelCostRates,
  type ModelCostRate,
} from "@langwatch/model-provider-contract";

import { judgeCostOf } from "./judge-structured.rules.ts";
import type { ChatCallQuantities } from "./vercel-provider-usage.rules.ts";

/** The rate version a row priced by the project's own cost rule carries. */
export const PROJECT_COST_RULE_RATE_VERSION = "project-cost-rule";

/** The project's price for one call; none when no project rule matches the model. */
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
  const cost = judgeCostOf({
    model,
    usage: {
      inputTokens: quantities.input_tokens,
      cacheReadInputTokens: quantities.cache_read_input_tokens,
      cacheWriteInputTokens: quantities.cache_creation_input_tokens,
      outputTokens: quantities.output_tokens,
      reasoningTokens: quantities.reasoning_tokens,
    },
    cacheWrite1hTokens: quantities.cache_creation_1h_tokens,
    projectRates,
    catalogueRates: getStaticModelCostRates(),
  });
  if (!cost.priced) return undefined;
  return {
    costNanoUsd: Math.round(cost.usd * NANO_USD_PER_USD),
    rateVersion: PROJECT_COST_RULE_RATE_VERSION,
  };
}
