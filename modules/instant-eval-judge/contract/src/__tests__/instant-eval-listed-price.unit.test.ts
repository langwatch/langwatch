/**
 * LangWatch Instant's listed price is pinned to the rate Instant Evals charges, so a change to
 * either fails here first.
 * Spec: modules/model-provider/specs/langwatch-hosted-models-catalogue.feature
 */
import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { INSTANT_EVAL_PRICING } from "../instant-eval-pricing.ts";

describe("given LangWatch Instant's listed price", () => {
  /** @scenario "Instant's listed price is the price Instant Evals charges" */
  it("equals the Instant Evals rate times its markup, to three decimals", () => {
    const listed = LANGWATCH_HOSTED_MODELS.find(
      (model) => model.id === "langwatch/instant-preview",
    )?.listedPrice;
    const charged = INSTANT_EVAL_PRICING.usdPerMillionInputTokens * INSTANT_EVAL_PRICING.markup;

    expect(listed?.unit).toBe("tokens");
    expect(listed?.unit === "tokens" ? listed.inputUsdPer1M : undefined).toBeCloseTo(charged, 3);
  });
});
