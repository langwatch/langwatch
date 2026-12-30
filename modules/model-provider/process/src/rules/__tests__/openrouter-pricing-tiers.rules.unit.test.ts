import { describe, expect, it } from "vitest";

import { pricingTiersOfOpenRouterOverrides } from "../openrouter-pricing-tiers.rules.ts";

describe("pricingTiersOfOpenRouterOverrides", () => {
  describe("given OpenRouter lists a model with a price override from 100,000 prompt tokens", () => {
    // Lifted from OpenRouter's /api/v1/models entry for anthropic/claude-haiku-5.5.
    const overrides = [
      {
        min_prompt_tokens: 100000,
        prompt: "0.0000005",
        completion: "0.0000025",
        input_cache_read: "0.00000005",
        input_cache_write: "0.000000625",
        input_cache_write_1h: "0.000001",
      },
    ];

    /** @scenario "The registry sync keeps OpenRouter's prompt-size price overrides as tiers" */
    it("keeps the override as a tier above 100,000 prompt tokens with its rates", () => {
      expect(pricingTiersOfOpenRouterOverrides(overrides)).toEqual([
        {
          promptTokensAbove: 100000,
          inputCostPerToken: 0.0000005,
          outputCostPerToken: 0.0000025,
          inputCacheReadPerToken: 0.00000005,
          inputCacheWritePerToken: 0.000000625,
          inputCacheWrite1hPerToken: 0.000001,
        },
      ]);
    });

    it("lists several thresholds lowest first and names only the rates upstream named", () => {
      const tiers = pricingTiersOfOpenRouterOverrides([
        { min_prompt_tokens: 256000, prompt: "0.0000002" },
        { min_prompt_tokens: 32000, prompt: "0.0000001", audio: "0.000004" },
      ]);

      expect(tiers).toEqual([
        { promptTokensAbove: 32000, inputCostPerToken: 0.0000001, audioCostPerToken: 0.000004 },
        { promptTokensAbove: 256000, inputCostPerToken: 0.0000002 },
      ]);
    });
  });

  describe("given an override naming a zero rate", () => {
    it("leaves the zero rate out so the bucket keeps its base rate", () => {
      const tiers = pricingTiersOfOpenRouterOverrides([
        { min_prompt_tokens: 128000, prompt: "0.000004", input_cache_write: "0" },
      ]);

      expect(tiers).toEqual([{ promptTokensAbove: 128000, inputCostPerToken: 0.000004 }]);
    });
  });

  describe("given OpenRouter lists a model whose overrides depend on the hour of the day", () => {
    /** @scenario "The registry sync drops time-of-day price overrides" */
    it("carries no tier", () => {
      const tiers = pricingTiersOfOpenRouterOverrides([
        { utc_start: 1500, utc_end: 100, prompt: "0.000000075", completion: "0.0000003" },
        { utc_start: 100, utc_end: 1500, prompt: "0.00000015", completion: "0.0000006" },
      ]);

      expect(tiers).toEqual([]);
    });

    it("carries no tier for a prompt-size override that also names a weekday", () => {
      const tiers = pricingTiersOfOpenRouterOverrides([
        { min_prompt_tokens: 100000, utc_days: ["monday"], prompt: "0.0000005" },
      ]);

      expect(tiers).toEqual([]);
    });
  });

  describe("given overrides that are missing or malformed", () => {
    it("carries no tier rather than failing the sync", () => {
      expect(pricingTiersOfOpenRouterOverrides(undefined)).toEqual([]);
      expect(pricingTiersOfOpenRouterOverrides("not a list")).toEqual([]);
      expect(pricingTiersOfOpenRouterOverrides([{ min_prompt_tokens: -5, prompt: "1" }])).toEqual(
        [],
      );
      expect(
        pricingTiersOfOpenRouterOverrides([{ min_prompt_tokens: 1000, prompt: "abc" }]),
      ).toEqual([]);
    });
  });
});
