import {
  computeCost,
  getStaticModelCostRates,
  llmModels,
  findMatchingModelCost,
  type ModelCostRate,
} from "@langwatch/model-provider-contract";

import type { SpendUsage } from "./gateway-spend.schemas.ts";

// Quantities in, integer nano-USD out, deterministic per (model, quantities, rate version);
// the gateway's spend pipeline and governance's pulled usage both rate through it.

export const NANO_USD_PER_USD = 1_000_000_000;

/** Stable identities for the two catalog faults; what an alert or a log filter keys on. */
export const UNPRICED_QUANTITIES_CODE = "spend_rating.unpriced_quantities";
export const NO_RATE_RULE_CODE = "spend_rating.no_rate_rule";

export type SpendRatingFault = {
  code: typeof UNPRICED_QUANTITIES_CODE | typeof NO_RATE_RULE_CODE;
  measured: Record<string, number>;
};

/** Quantities reported for display that no rate ever prices. */
const UNPRICED_QUANTITY_NAMES = new Set<string>(["image_count"]);

function measuredQuantities(usage: SpendUsage): Record<string, number> {
  const measured: Record<string, number> = {};
  for (const [name, value] of Object.entries(usage)) {
    if (UNPRICED_QUANTITY_NAMES.has(name)) continue;
    if (typeof value === "number" && value > 0) measured[name] = value;
  }
  return measured;
}

/** A rule whose every rate is zero is a deliberately free model, not a catalog fault. */
function pricesAnything(rule: ModelCostRate): boolean {
  return [
    rule.inputCostPerToken,
    rule.outputCostPerToken,
    rule.cacheReadCostPerToken,
    rule.cacheCreationCostPerToken,
    rule.cacheCreation1hCostPerToken,
    rule.inputAudioCostPerToken,
    rule.outputAudioCostPerToken,
    rule.cacheReadAudioCostPerToken,
    rule.inputImageCostPerToken,
    rule.outputImageCostPerToken,
    rule.inputCostPerCharacter,
    rule.inputCostPerSecond,
    rule.webSearchCostPerQuery,
  ].some((rate) => (rate ?? 0) > 0);
}

/**
 * Prefix on the rate version of a row that burned something and rated at zero because of a
 * catalog fault, so the ledger can be filtered for spend nobody was charged for.
 */
export const UNPRICED_RATE_VERSION_PREFIX = "unpriced:";

/** The rate version of a row model-provider priced by the project's own cost rule (10986). */
export const PROJECT_COST_RULE_RATE_VERSION = "project-cost-rule";

export function isUnpricedRateVersion(rateVersion: string): boolean {
  return rateVersion.startsWith(UNPRICED_RATE_VERSION_PREFIX);
}

/** Rate identity stamped when the caller carried none: the registry's regeneration date. */
export function currentRegistryRateVersion(): string {
  const date = (llmModels.updatedAt ?? "").slice(0, 10);
  return date ? `registry@${date}` : "registry@unversioned";
}

export function rateSpendNanoUsd({
  model,
  usage,
  rateVersion,
  promptTokensForTier,
}: {
  model: string;
  usage: SpendUsage;
  rateVersion?: string;
  /** One call's prompt size when `usage` sums calls; unset, the usage is one request's. */
  promptTokensForTier?: number;
}): { costNanoUsd: number; rateVersion: string } {
  const rate = findMatchingModelCost(model, getStaticModelCostRates())[0];
  const usd = rate
    ? computeCost({
        rate,
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        cacheReadTokens: usage.cache_read_input_tokens,
        cacheReadAudioTokens: usage.cache_read_audio_tokens,
        cacheCreationTokens: usage.cache_creation_input_tokens,
        cacheCreation1hTokens: usage.cache_creation_1h_tokens,
        inputAudioTokens: usage.input_audio_tokens,
        outputAudioTokens: usage.output_audio_tokens,
        inputImageTokens: usage.input_image_tokens,
        outputImageTokens: usage.output_image_tokens,
        inputCharacters: usage.input_chars,
        // The one conversion of the duration quantity: integer milliseconds everywhere else.
        audioSeconds: usage.audio_ms / 1000,
        webSearchRequests: usage.web_search_requests,
        ...(promptTokensForTier === undefined ? {} : { promptTokensForTier }),
      })
    : 0;
  const costNanoUsd = Math.round((usd ?? 0) * NANO_USD_PER_USD);
  const version =
    rateVersion && rateVersion.length > 0 ? rateVersion : currentRegistryRateVersion();
  const unpriced =
    costNanoUsd === 0 &&
    Object.keys(measuredQuantities(usage)).length > 0 &&
    findSpendRatingFaults({ model, usage }).some((fault) => Object.keys(fault.measured).length > 0);
  return {
    costNanoUsd,
    rateVersion:
      unpriced && !isUnpricedRateVersion(version)
        ? `${UNPRICED_RATE_VERSION_PREFIX}${version}`
        : version,
  };
}

/**
 * Why a request that burned something rated at zero: an unknown model, or a rule pricing none
 * of the reported quantities. Empty when nothing was measured or the model is free on purpose.
 */
export function findSpendRatingFaults({
  model,
  usage,
}: {
  model: string;
  usage: SpendUsage;
}): SpendRatingFault[] {
  if (!model || model === "unknown") return [];
  const measured = measuredQuantities(usage);
  const rule = findMatchingModelCost(model, getStaticModelCostRates())[0];
  if (!rule) return [{ code: NO_RATE_RULE_CODE, measured }];
  if (Object.keys(measured).length === 0 || !pricesAnything(rule)) return [];
  return [{ code: UNPRICED_QUANTITIES_CODE, measured }];
}
