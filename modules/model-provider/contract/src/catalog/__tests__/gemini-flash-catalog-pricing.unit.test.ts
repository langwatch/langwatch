/**
 * Google's introductory prices for Gemini 3.8, 3.7 and 3.6 Flash end on 31 December 2026, so the
 * overlay holds the list prices from 1 January 2027.
 * @see modules/model-provider/specs/model-catalog-keeps-prices.feature
 */
import { describe, expect, it } from "vitest";

import { findMatchingModelCost } from "../../model-cost.ts";
import { llmModels } from "../model-catalog.ts";
import { getStaticModelCostRates } from "../static-model-costs.ts";

const FLASH_MODELS = ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash"];

describe("Gemini Flash catalog pricing", () => {
  const costs = getStaticModelCostRates();

  describe("when a span names a Gemini Flash model", () => {
    /** @scenario A Gemini Flash call costs what Google lists from January 2027 */
    it.each(
      FLASH_MODELS.flatMap((model) =>
        ["gemini", "google", "vertex_ai"].map((prefix) => ({ model, prefix })),
      ),
    )("prices $prefix/$model at Google's list price", ({ model, prefix }) => {
      const [match] = findMatchingModelCost(`${prefix}/${model}`, costs);

      expect(match).toMatchObject({
        model: `gemini/${model}`,
        inputCostPerToken: 1.5e-6,
        outputCostPerToken: 7.5e-6,
        cacheReadCostPerToken: 1.5e-7,
      });
      // 1.00 USD per million tokens per hour of storage, for five minutes.
      expect(match?.cacheCreationCostPerToken).toBeCloseTo(1e-6 / 12, 15);
    });

    /** @scenario A Gemini Flash call costs what Google lists from January 2027 */
    it.each(FLASH_MODELS)("prices %s's images, audio and thinking like its text", (model) => {
      expect(llmModels.models[`gemini/${model}`]?.pricing).toMatchObject({
        imageCostPerToken: 1.5e-6,
        audioCostPerToken: 1.5e-6,
        internalReasoningCostPerToken: 7.5e-6,
      });
    });
  });

  describe("when the batch entries are read", () => {
    // The weekly sync rewrites the batch rows, so this checks no exact price.
    /** @scenario The Gemini Flash batch entries cost less than the standard ones */
    it.each(FLASH_MODELS)("lists %s's batch entry below the standard rate", (model) => {
      const standard = llmModels.models[`gemini/${model}`]?.pricing;
      const batch = llmModels.models[`gemini/${model}:batch`]?.pricing;
      for (const field of [
        "inputCostPerToken",
        "outputCostPerToken",
        "inputCacheReadPerToken",
      ] as const) {
        expect(batch?.[field], field).toBeGreaterThan(0);
        expect(batch?.[field], field).toBeLessThan(standard![field]!);
      }
    });
  });
});
