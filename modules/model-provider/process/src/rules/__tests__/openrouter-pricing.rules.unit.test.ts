import { describe, expect, it } from "vitest";

import { mapOpenRouterPricing } from "../openrouter-pricing.rules.ts";

describe("mapOpenRouterPricing", () => {
  describe("when OpenRouter prices Claude Haiku 5.5 with a prompt-length override", () => {
    /** @scenario "The sync maps OpenRouter's prompt-length override onto the catalogue pricing" */
    it("carries a tier above 100,000 prompt tokens at the override's rates", () => {
      const pricing = mapOpenRouterPricing({
        pricing: {
          prompt: "0.0000001",
          completion: "0.0000005",
          webSearch: "0.01",
          inputCacheRead: "0.00000001",
          inputCacheWrite: "0.000000125",
        },
        raw: {
          prompt: "0.0000001",
          completion: "0.0000005",
          web_search: "0.01",
          input_cache_read: "0.00000001",
          input_cache_write: "0.000000125",
          input_cache_write_1h: "0.0000002",
          overrides: [
            {
              min_prompt_tokens: 100000,
              prompt: "0.0000005",
              completion: "0.0000025",
              input_cache_read: "0.00000005",
              input_cache_write: "0.000000625",
              input_cache_write_1h: "0.000001",
            },
          ],
        },
      });

      expect(pricing).toEqual({
        inputCostPerToken: 1e-7,
        outputCostPerToken: 5e-7,
        inputCacheReadPerToken: 1e-8,
        inputCacheWritePerToken: 1.25e-7,
        inputCacheWrite1hPerToken: 2e-7,
        webSearchCostPerQuery: 0.01,
        promptLengthTiers: [
          {
            abovePromptTokens: 100000,
            inputCostPerToken: 5e-7,
            outputCostPerToken: 2.5e-6,
            inputCacheReadPerToken: 5e-8,
            inputCacheWritePerToken: 6.25e-7,
            inputCacheWrite1hPerToken: 1e-6,
          },
        ],
      });
    });
  });

  describe("when OpenRouter's overrides are priced by time of day", () => {
    /** @scenario "An override that is not priced by prompt length is not kept as a tier" */
    it("carries no prompt-length tier", () => {
      const pricing = mapOpenRouterPricing({
        pricing: { prompt: "0.00000015", completion: "0.0000006" },
        raw: {
          prompt: "0.00000015",
          completion: "0.0000006",
          overrides: [
            { utc_start: 1500, utc_end: 100, prompt: "0.000000075", completion: "0.0000003" },
          ],
        },
      });

      expect(pricing).toEqual({ inputCostPerToken: 1.5e-7, outputCostPerToken: 6e-7 });
    });
  });

  describe("when an override names a weekday as well as a prompt length", () => {
    /** @scenario "An override with a condition besides prompt length is not kept as a tier" */
    it("carries no prompt-length tier", () => {
      const pricing = mapOpenRouterPricing({
        pricing: { prompt: "0.000001", completion: "0.000004" },
        raw: {
          overrides: [
            {
              min_prompt_tokens: 200000,
              utc_days: ["saturday"],
              prompt: "0.000002",
              completion: "0.000008",
            },
            {
              min_prompt_tokens: 200000,
              peak_only: true,
              prompt: "0.000003",
              completion: "0.00001",
            },
          ],
        },
      });

      expect(pricing.promptLengthTiers).toBeUndefined();
    });
  });

  describe("when an override states only an input price", () => {
    /** @scenario "An override that states only some prices is kept with only those prices" */
    it("keeps the tier with that input price and no other price", () => {
      const pricing = mapOpenRouterPricing({
        pricing: { prompt: "0.0000025", completion: "0.00001" },
        raw: { overrides: [{ min_prompt_tokens: 200000, prompt: "0.000005" }] },
      });

      expect(pricing.promptLengthTiers).toEqual([
        { abovePromptTokens: 200000, inputCostPerToken: 5e-6 },
      ]);
    });
  });

  describe('when an override prices cache writes at "0"', () => {
    /** @scenario "A tier's explicit zero cache price is kept as free" */
    it("keeps the zero and leaves out the cache prices it does not state", () => {
      const pricing = mapOpenRouterPricing({
        pricing: { prompt: "0.000002", completion: "0.000006" },
        raw: {
          overrides: [
            {
              min_prompt_tokens: 200000,
              prompt: "0.000004",
              completion: "0.000012",
              input_cache_read: "0.000001",
              input_cache_write: "0",
              input_cache_write_1h: "not-a-price",
            },
          ],
        },
      });

      expect(pricing.promptLengthTiers).toEqual([
        {
          abovePromptTokens: 200000,
          inputCostPerToken: 4e-6,
          outputCostPerToken: 1.2e-5,
          inputCacheReadPerToken: 1e-6,
          inputCacheWritePerToken: 0,
        },
      ]);
    });
  });
});
