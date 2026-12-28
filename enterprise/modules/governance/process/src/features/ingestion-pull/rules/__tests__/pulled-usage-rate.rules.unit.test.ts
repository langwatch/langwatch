// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * @vitest-environment node
 *
 * A pulled usage bucket sums many calls, so it is rated at the base rates.
 * Spec: modules/model-provider/specs/model-price-long-context-tiers.feature
 */
import { llmModels } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { ratePulledUsage } from "../pulled-usage-rate.rules.ts";

describe("ratePulledUsage", () => {
  describe("given a Claude Haiku 5.5 bucket of 150,000 input tokens", () => {
    /** @scenario "A pulled usage bucket is priced at the base rates" */
    it("rates the bucket at the base input rate, not the long-context one", () => {
      const { costNanoUsd } = ratePulledUsage({
        model: "claude-haiku-5-5",
        quantities: {
          tokensInput: 150_000,
          tokensOutput: 0,
          tokensCacheRead: 0,
          tokensCacheWrite: 0,
        },
      });
      const { inputCostPerToken, tiers } = llmModels.models["anthropic/claude-haiku-5-5"]!.pricing;
      expect(tiers![0]!.inputCostPerToken).toBeGreaterThan(inputCostPerToken);
      expect(costNanoUsd).toBe(Math.round(150_000 * inputCostPerToken * 1e9));
    });
  });
});
