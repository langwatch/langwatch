import type { LLMModelPricing, LLMModelPromptLengthTier } from "@langwatch/model-provider-contract";
import type { Model } from "@openrouter/sdk/models";

/** A model's `pricing` object as OpenRouter's raw response carries it, snake_case keys and all. */
export type OpenRouterRawPricing = Record<string, unknown>;

const parsePrice = (value: unknown): number =>
  typeof value === "string" || typeof value === "number" ? parseFloat(String(value)) || 0 : 0;

/**
 * OpenRouter's pricing mapped to catalogue pricing. `raw` carries the keys the SDK's generated
 * schema omits: `input_cache_write_1h` and the `overrides` that hold prompt-length tiers.
 */
export function mapOpenRouterPricing({
  pricing,
  raw,
}: {
  pricing: Model["pricing"];
  raw?: OpenRouterRawPricing;
}): LLMModelPricing {
  const result: LLMModelPricing = {
    inputCostPerToken: parsePrice(pricing.prompt),
    outputCostPerToken: parsePrice(pricing.completion),
  };

  const inputCacheRead = parsePrice(pricing.inputCacheRead);
  if (inputCacheRead > 0) result.inputCacheReadPerToken = inputCacheRead;

  const inputCacheWrite = parsePrice(pricing.inputCacheWrite);
  if (inputCacheWrite > 0) result.inputCacheWritePerToken = inputCacheWrite;

  // The hour-long prompt-cache write rate. Without it the catalog falls back
  // to a hardcoded 2x-of-input derivation that only covers Anthropic ids.
  const inputCacheWrite1h = parsePrice(raw?.input_cache_write_1h);
  if (inputCacheWrite1h > 0) result.inputCacheWrite1hPerToken = inputCacheWrite1h;

  const imageCost = parsePrice(pricing.image);
  if (imageCost > 0) result.imageCostPerToken = imageCost;

  const imageOutput = parsePrice(pricing.imageOutput);
  if (imageOutput > 0) result.imageOutputCostPerToken = imageOutput;

  const audioCost = parsePrice(pricing.audio);
  if (audioCost > 0) result.audioCostPerToken = audioCost;

  const internalReasoning = parsePrice(pricing.internalReasoning);
  if (internalReasoning > 0) result.internalReasoningCostPerToken = internalReasoning;

  const webSearch = parsePrice(pricing.webSearch);
  if (webSearch > 0) result.webSearchCostPerQuery = webSearch;

  const promptLengthTiers = mapPromptLengthTiers(raw?.overrides);
  if (promptLengthTiers.length > 0) result.promptLengthTiers = promptLengthTiers;

  return result;
}

/**
 * The overrides priced by prompt length. An override with no `min_prompt_tokens` (OpenRouter
 * also publishes time-of-day overrides) or no input and output rate is not a prompt-length tier.
 */
function mapPromptLengthTiers(overrides: unknown): LLMModelPromptLengthTier[] {
  if (!Array.isArray(overrides)) return [];
  return overrides.flatMap((override: unknown): LLMModelPromptLengthTier[] => {
    if (typeof override !== "object" || override === null) return [];
    const fields = override as Record<string, unknown>;
    const abovePromptTokens = parsePrice(fields.min_prompt_tokens);
    const inputCostPerToken = parsePrice(fields.prompt);
    const outputCostPerToken = parsePrice(fields.completion);
    if (abovePromptTokens <= 0 || inputCostPerToken <= 0 || outputCostPerToken <= 0) return [];

    const tier: LLMModelPromptLengthTier = {
      abovePromptTokens,
      inputCostPerToken,
      outputCostPerToken,
    };
    const inputCacheRead = parsePrice(fields.input_cache_read);
    if (inputCacheRead > 0) tier.inputCacheReadPerToken = inputCacheRead;
    const inputCacheWrite = parsePrice(fields.input_cache_write);
    if (inputCacheWrite > 0) tier.inputCacheWritePerToken = inputCacheWrite;
    const inputCacheWrite1h = parsePrice(fields.input_cache_write_1h);
    if (inputCacheWrite1h > 0) tier.inputCacheWrite1hPerToken = inputCacheWrite1h;
    return [tier];
  });
}
