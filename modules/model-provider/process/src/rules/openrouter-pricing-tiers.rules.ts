import {
  modelPricingTierSchema,
  type LLMModelPricingTier,
} from "@langwatch/model-provider-contract";
import { z } from "zod";

const price = z
  .union([z.string(), z.number()])
  .transform((value) => Number(value))
  .pipe(z.number().finite().nonnegative());

/**
 * One entry of OpenRouter's raw `pricing.overrides`: rates that replace the base ones once the
 * prompt reaches `min_prompt_tokens`, or for an hour-of-day window (`utc_start`/`utc_end`).
 */
const openRouterOverrideSchema = z.looseObject({
  min_prompt_tokens: z.number().int().positive().optional(),
  utc_start: z.number().optional(),
  utc_end: z.number().optional(),
  prompt: price.optional(),
  completion: price.optional(),
  input_cache_read: price.optional(),
  input_cache_write: price.optional(),
  input_cache_write_1h: price.optional(),
  audio: price.optional(),
});

const openRouterOverridesSchema = z.array(z.unknown()).catch([]);

/**
 * The prompt-size tiers in OpenRouter's raw `pricing.overrides`, lowest threshold first. An
 * hour-of-day override or one that does not parse is dropped: the catalogue prices by prompt size.
 * Spec: modules/model-provider/specs/model-price-long-context-tiers.feature
 */
export function pricingTiersOfOpenRouterOverrides(overrides: unknown): LLMModelPricingTier[] {
  return openRouterOverridesSchema
    .parse(overrides ?? [])
    .flatMap((entry): LLMModelPricingTier[] => {
      const parsed = openRouterOverrideSchema.safeParse(entry);
      if (!parsed.success) return [];
      const override = parsed.data;
      const isTimeOfDay = override.utc_start !== undefined || override.utc_end !== undefined;
      if (override.min_prompt_tokens === undefined || isTimeOfDay) return [];
      return [
        withoutUnset({
          promptTokensAbove: override.min_prompt_tokens,
          inputCostPerToken: override.prompt,
          outputCostPerToken: override.completion,
          inputCacheReadPerToken: override.input_cache_read,
          inputCacheWritePerToken: override.input_cache_write,
          inputCacheWrite1hPerToken: override.input_cache_write_1h,
          audioCostPerToken: override.audio,
        }),
      ];
    })
    .toSorted((left, right) => left.promptTokensAbove - right.promptTokensAbove);
}

/** The tier without unnamed or zero rates, as base pricing drops them: each keeps the base rate. */
function withoutUnset(tier: {
  promptTokensAbove: number;
  [rate: string]: number | undefined;
}): LLMModelPricingTier {
  return modelPricingTierSchema.parse(
    Object.fromEntries(
      Object.entries(tier).filter(([, value]) => value !== undefined && value !== 0),
    ),
  );
}
