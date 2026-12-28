/**
 * Doubleword catalog ids keep the vendor's own slash, and a span naming one is priced at
 * Doubleword's realtime rate from the catalog.
 * @see specs/model-providers/doubleword-provider.feature
 */
import { describe, expect, it } from "vitest";

import { findMatchingModelCost } from "../../model-cost.ts";
import { llmModels } from "../model-catalog.ts";
import { getStaticModelCostRates } from "../static-model-costs.ts";

describe("Doubleword catalog pricing", () => {
  const costs = getStaticModelCostRates();

  describe("when a span names a Doubleword model with its vendor slash", () => {
    /** @scenario A Doubleword call is priced from the catalog */
    it("prices it at Doubleword's realtime rate for that model", () => {
      // Any of them: Doubleword retires models, and the sync follows it.
      const [modelId = "", entry] =
        Object.entries(llmModels.models).find(
          ([id, { pricing }]) =>
            /^doubleword\/[^/]+\/[^/]+$/.test(id) && pricing.inputCostPerToken > 0,
        ) ?? [];
      const catalogPricing = entry?.pricing;
      expect(catalogPricing).toBeDefined();

      const [match] = findMatchingModelCost(modelId, costs);

      expect(match?.model).toBe(modelId);
      expect(match?.inputCostPerToken).toBe(catalogPricing?.inputCostPerToken);
      expect(match?.outputCostPerToken).toBe(catalogPricing?.outputCostPerToken);
    });
  });
});
