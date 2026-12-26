/**
 * OpenRouter rounds the cache read price of three small OpenAI models up, so the overlay holds
 * the prices OpenAI lists.
 * @see modules/model-provider/specs/model-catalog-keeps-prices.feature
 */
import { describe, expect, it } from "vitest";

import { computeCost, findMatchingModelCost } from "../../model-cost.ts";
import { getStaticModelCostRates } from "../static-model-costs.ts";

const PER_MILLION = 1_000_000;

describe("OpenAI cache read pricing", () => {
  const costs = getStaticModelCostRates();

  describe("when a span names a small OpenAI model and read its prompt from the cache", () => {
    /** @scenario A small OpenAI model's cache reads cost what OpenAI lists */
    it.each([
      { modelId: "openai/gpt-5-nano", cacheRead: 5e-9 },
      { modelId: "openai/gpt-5-mini", cacheRead: 2.5e-8 },
      { modelId: "openai/gpt-4.1-nano", cacheRead: 2.5e-8 },
    ])("prices the cache reads of $modelId at OpenAI's own rate", ({ modelId, cacheRead }) => {
      const [match] = findMatchingModelCost(modelId, costs);

      expect(match?.model).toBe(modelId);
      expect(match?.cacheReadCostPerToken).toBe(cacheRead);
      expect(
        match &&
          computeCost({
            rate: match,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: PER_MILLION,
            cacheCreationTokens: 0,
            cacheCreation1hTokens: 0,
            inputAudioTokens: 0,
            outputAudioTokens: 0,
          }),
      ).toBeCloseTo(cacheRead * PER_MILLION, 12);
    });
  });
});
