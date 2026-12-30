/**
 * LangWatch Instant's listed price is pinned to the rate Instant Evals charges, so a change to
 * either fails here first.
 * Spec: modules/model-provider/specs/langwatch-hosted-models-catalogue.feature
 */
import {
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_HOSTED_MODELS,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  INSTANT_EVAL_PRICING,
  INSTANT_EVAL_SPEND_MODEL,
  NANO_USD_PER_USD,
  toNanoUsdPrecision,
} from "../instant-eval-pricing.ts";

describe("given LangWatch Instant's listed price", () => {
  /** @scenario "Instant's listed price is the price Instant Evals charges" */
  it("equals the Instant Evals rate times its markup, to the nano-USD", () => {
    const listed = LANGWATCH_HOSTED_MODELS.find(
      (model) => model.id === "langwatch/instant-preview",
    )?.listedPrice;
    const chargedNano = Math.round(
      toNanoUsdPrecision(
        INSTANT_EVAL_PRICING.usdPerMillionInputTokens * INSTANT_EVAL_PRICING.markup,
      ) * NANO_USD_PER_USD,
    );

    expect(listed?.unit).toBe("tokens");
    const listedUsd = listed?.unit === "tokens" ? listed.inputUsdPer1M : undefined;
    expect(Math.round((listedUsd ?? Number.NaN) * NANO_USD_PER_USD)).toBe(chargedNano);
  });
});

describe("given an unrouted judgement's spend model", () => {
  /** @scenario "An unrouted spend row names the product, never a backend" */
  it("is the public id LangWatch Instant is listed under", () => {
    expect(INSTANT_EVAL_SPEND_MODEL).toBe(LANGWATCH_DECISION_MODEL_ID);
  });
});
