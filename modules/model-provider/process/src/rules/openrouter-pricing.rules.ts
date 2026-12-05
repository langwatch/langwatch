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

/** Every price key OpenRouter's pricing carries; any other key on an override is a condition. */
const OPENROUTER_PRICE_KEYS = new Set([
  "prompt",
  "completion",
  "request",
  "image",
  "image_token",
  "image_output",
  "audio",
  "audio_output",
  "input_audio_cache",
  "web_search",
  "internal_reasoning",
  "input_cache_read",
  "input_cache_write",
  "input_cache_write_1h",
  "discount",
]);

const TIER_PRICE_FIELDS = [
  ["prompt", "inputCostPerToken"],
  ["completion", "outputCostPerToken"],
  ["input_cache_read", "inputCacheReadPerToken"],
  ["input_cache_write", "inputCacheWritePerToken"],
  ["input_cache_write_1h", "inputCacheWrite1hPerToken"],
] as const;

/** Whether a value states a price: "0" is free; absent, unparseable or negative states none. */
function isStatedPrice(value: unknown): value is string | number {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0;
  if (typeof value !== "string" || value.trim() === "") return false;
  const price = Number(value);
  return Number.isFinite(price) && price >= 0;
}

/**
 * The overrides whose only condition is `min_prompt_tokens`, in feed order, each with just the
 * prices it states. An override with another condition (a time window, weekdays, anything
 * unknown) is skipped rather than kept as a tier that would apply unconditionally.
 */
function mapPromptLengthTiers(overrides: unknown): LLMModelPromptLengthTier[] {
  if (!Array.isArray(overrides)) return [];
  return overrides.flatMap((override: unknown): LLMModelPromptLengthTier[] => {
    if (typeof override !== "object" || override === null) return [];
    const fields = override as Record<string, unknown>;
    const conditions = Object.keys(fields).filter((key) => !OPENROUTER_PRICE_KEYS.has(key));
    const threshold = fields.min_prompt_tokens;
    if (conditions.length !== 1 || typeof threshold !== "number" || threshold <= 0) return [];

    const tier: LLMModelPromptLengthTier = { abovePromptTokens: threshold };
    for (const [source, target] of TIER_PRICE_FIELDS) {
      const price = fields[source];
      if (isStatedPrice(price)) tier[target] = Number(price);
    }
    return Object.keys(tier).length > 1 ? [tier] : [];
  });
}
