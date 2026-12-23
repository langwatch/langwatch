/**
 * Mistral 5 models are priced at the EU endpoint rate, list price plus 10 percent, because the
 * gateway sends Mistral calls to api.eu.mistral.ai.
 * @see specs/model-providers/mistral-provider.feature
 */
import { describe, expect, it } from "vitest";

import { findMatchingModelCost } from "../../model-cost.ts";
import { getStaticModelCostRates } from "../static-model-costs.ts";

const EU_UPLIFT = 1.1;
const PER_MILLION = 1_000_000;

describe("Mistral catalog pricing", () => {
  const costs = getStaticModelCostRates();

  describe("when a span names a Mistral 5 model through the gateway prefix", () => {
    /** @scenario A Mistral 5 call is priced at the EU endpoint rate */
    it.each([
      { modelId: "mistral/mistral-5-nano", input: 0.105, cached: 0.0125, output: 0.3 },
      { modelId: "mistral/mistral-5-flash", input: 0.21, cached: 0.025, output: 0.6 },
    ])("prices $modelId at list price plus 10 percent", ({ modelId, input, cached, output }) => {
      const [match] = findMatchingModelCost(modelId, costs);

      expect(match?.model).toBe(modelId.replace("mistral/", "mistralai/"));
      expect(match?.inputCostPerToken).toBeCloseTo((input * EU_UPLIFT) / PER_MILLION, 15);
      expect(match?.cacheReadCostPerToken).toBeCloseTo((cached * EU_UPLIFT) / PER_MILLION, 15);
      expect(match?.outputCostPerToken).toBeCloseTo((output * EU_UPLIFT) / PER_MILLION, 15);
    });
  });
});
