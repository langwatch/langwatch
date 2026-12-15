/**
 * The pinned Jev version has a registry price, so a budget on a key that calls it counts its
 * spend. Spec: specs/ai-gateway/systemone-endpoint.feature
 */
import { describe, expect, it } from "vitest";

import { spendUsageSchema } from "../features/spend/gateway-spend.schemas.ts";
import { isUnpricedRateVersion, rateSpendNanoUsd } from "../features/spend/gateway.spend-rating.ts";

const aMillionInputTokens = spendUsageSchema.parse({ input_tokens: 1_000_000 });

describe("rating a System One call", () => {
  describe("given the gateway's spend record names the bare pinned version", () => {
    /** @scenario "The pinned Jev version is priced, so a budget counts its calls" */
    it("costs 0.042 USD for a million input tokens", () => {
      const { costNanoUsd, rateVersion } = rateSpendNanoUsd({
        model: "jev-1.14.0",
        usage: aMillionInputTokens,
      });

      expect(costNanoUsd).toBe(42_000_000);
      expect(rateVersion).toMatch(/^registry@/);
      expect(isUnpricedRateVersion(rateVersion)).toBe(false);
    });
  });

  describe("given the provider-prefixed spelling", () => {
    it("costs the same", () => {
      expect(
        rateSpendNanoUsd({ model: "typesafe/jev-1.14.0", usage: aMillionInputTokens }).costNanoUsd,
      ).toBe(42_000_000);
    });
  });

  describe("given output tokens, which Jev does not bill", () => {
    it("charges nothing for them", () => {
      const usage = spendUsageSchema.parse({ input_tokens: 0, output_tokens: 500 });
      expect(rateSpendNanoUsd({ model: "jev-1.14.0", usage }).costNanoUsd).toBe(0);
    });
  });
});
