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
});
