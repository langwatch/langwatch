import { describe, expect, it } from "vitest";

import { getStaticModelCostRates } from "../catalog/static-model-costs.ts";
import { computeCost, estimateModelCost } from "../model-cost.ts";
import type { ModelCostRate } from "../model-provider.ts";

const priceHaiku55 = ({
  promptTokens,
  completionTokens,
  attrs = {},
}: {
  promptTokens: number;
  completionTokens: number;
  attrs?: Record<string, unknown>;
}): number =>
  estimateModelCost(
    { model: "claude-haiku-5-5", promptTokens, completionTokens, attrs },
    getStaticModelCostRates(),
  );

describe("estimateModelCost with Claude Haiku 5.5's prompt-length tier", () => {
  describe("when the prompt is over 100,000 tokens", () => {
    /** @scenario "A Haiku 5.5 call whose prompt is over 100,000 tokens is priced at the long-prompt tier" */
    it("charges every token at the long-prompt rates", () => {
      const cost = priceHaiku55({ promptTokens: 150_000, completionTokens: 2_000 });

      // 150,000 x $0.50/MTok + 2,000 x $2.50/MTok
      expect(cost).toBeCloseTo(0.08, 12);
    });
  });

  describe("when cache reads and writes take the prompt over 100,000 tokens", () => {
    /** @scenario "Cache reads and writes count toward the prompt length" */
    it("charges every token, cached ones included, at the long-prompt rates", () => {
      const cost = priceHaiku55({
        promptTokens: 20_000,
        completionTokens: 1_000,
        attrs: {
          "gen_ai.usage.cache_read.input_tokens": 70_000,
          "gen_ai.usage.cache_creation.input_tokens": 15_000,
        },
      });

      // 20,000 x $0.50 + 70,000 x $0.05 + 15,000 x $0.625 + 1,000 x $2.50, per MTok
      expect(cost).toBeCloseTo(0.025375, 12);
    });
  });

  describe("when the prompt is exactly 100,000 tokens", () => {
    /** @scenario "A Haiku 5.5 call whose prompt is exactly 100,000 tokens stays on the base rates" */
    it("charges every token at the base rates", () => {
      const cost = priceHaiku55({ promptTokens: 100_000, completionTokens: 1_000 });

      // 100,000 x $0.10/MTok + 1,000 x $0.50/MTok
      expect(cost).toBeCloseTo(0.0105, 12);
    });
  });
});

const baseRate = {
  model: "vendor/tiered-model",
  regex: "^(vendor\\/)?tiered-model",
  inputCostPerToken: 1e-6,
  outputCostPerToken: 2e-6,
} satisfies ModelCostRate;

const priceUnder = ({
  rate,
  inputTokens = 0,
  outputTokens = 0,
  inputAudioTokens = 0,
  outputAudioTokens = 0,
}: {
  rate: ModelCostRate;
  inputTokens?: number;
  outputTokens?: number;
  inputAudioTokens?: number;
  outputAudioTokens?: number;
}): number | undefined =>
  computeCost({
    rate,
    inputTokens,
    outputTokens,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    cacheCreation1hTokens: 0,
    inputAudioTokens,
    outputAudioTokens,
  });

describe("computeCost with a prompt-length tier", () => {
  describe("when the tier states an input price only", () => {
    /** @scenario "A price the tier leaves out is charged at the base price" */
    it("charges input at the tier price and output at the base price", () => {
      const cost = priceUnder({
        rate: {
          ...baseRate,
          promptLengthTiers: [{ abovePromptTokens: 100, inputCostPerToken: 5e-6 }],
        },
        inputTokens: 200,
        outputTokens: 10,
      });

      // 200 x 5e-6 + 10 x 2e-6
      expect(cost).toBeCloseTo(0.00102, 15);
    });
  });

  describe("when two applicable tiers are listed high threshold first", () => {
    /** @scenario "Overlapping tiers apply in their listed order, the later one winning each price it states" */
    it("charges the later tier's input price", () => {
      const cost = priceUnder({
        rate: {
          ...baseRate,
          promptLengthTiers: [
            { abovePromptTokens: 200, inputCostPerToken: 3e-6 },
            { abovePromptTokens: 100, inputCostPerToken: 2e-6 },
          ],
        },
        inputTokens: 300,
      });

      // 300 x 2e-6
      expect(cost).toBeCloseTo(0.0006, 15);
    });
  });

  describe("when a call over the threshold reports audio tokens and the rate has no audio rates", () => {
    /** @scenario "Audio tokens with no audio rate stay on the base text rate under a tier" */
    it("charges the audio tokens at the base text rates", () => {
      const cost = priceUnder({
        rate: {
          ...baseRate,
          promptLengthTiers: [
            { abovePromptTokens: 100, inputCostPerToken: 5e-6, outputCostPerToken: 1e-5 },
          ],
        },
        inputTokens: 200,
        inputAudioTokens: 100,
        outputAudioTokens: 10,
      });

      // 200 x 5e-6 (tier text) + 100 x 1e-6 and 10 x 2e-6 (base text, for audio)
      expect(cost).toBeCloseTo(0.00112, 15);
    });
  });
});
