import { describe, expect, it } from "vitest";

import { getStaticModelCostRates } from "../catalog/static-model-costs.ts";
import { estimateModelCost } from "../model-cost.ts";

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
