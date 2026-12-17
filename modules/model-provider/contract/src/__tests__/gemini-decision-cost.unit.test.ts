/**
 * @see specs/ai-gateway/gemini-decisions-endpoint.feature
 * @see specs/model-providers/instant-evals-decision-model.feature
 */
import { describe, expect, it } from "vitest";

import { findDecisionModel } from "../catalog/decision-models.ts";
import { getStaticModelCostRates } from "../catalog/static-model-costs.ts";
import { computeCost, findMatchingModelCost } from "../model-cost.ts";

const NO_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  cacheCreation1hTokens: 0,
  inputAudioTokens: 0,
  outputAudioTokens: 0,
  inputImageTokens: 0,
  outputImageTokens: 0,
  inputCharacters: 0,
  audioSeconds: 0,
  webSearchRequests: 0,
};

describe("given the gateway relays Google's Decisions API", () => {
  describe.each(["gemini-decision-1", "gemini-decision-2"])("when a %s call is priced", (model) => {
    /** @scenario A Gemini decisions call is priced at $0.10 per million input tokens in the price catalogue */
    it("records the input tokens at 0.10 per 1M and nothing for output", () => {
      const [rate] = findMatchingModelCost(`gemini/${model}`, getStaticModelCostRates());

      expect(rate?.model).toBe(`gemini/${model}`);
      expect(rate?.inputCostPerToken).toBeCloseTo(0.1 / 1_000_000, 15);
      expect(rate?.outputCostPerToken).toBe(0);
      expect(
        computeCost({ ...NO_USAGE, rate: rate!, inputTokens: 1_234_000 } as never),
      ).toBeCloseTo(0.1234, 10);
      expect(
        computeCost({
          ...NO_USAGE,
          rate: rate!,
          inputTokens: 1_000_000,
          outputTokens: 500,
        } as never),
      ).toBeCloseTo(0.1, 10);
    });
  });
});

describe("given Gemini Decision 2 is listed in a picker", () => {
  /** @scenario "A decision model is described in a line a picker can show whole" */
  it("describes it as Decision 1 is, with no release date that goes stale", () => {
    const decision1 = findDecisionModel("gemini/decisions:gemini-decision-1");
    const decision2 = findDecisionModel("gemini/decisions:gemini-decision-2");
    expect(decision2?.description).toBe(decision1?.description);
    expect(decision2?.description).not.toMatch(/\d{4}|released/);
  });
});
