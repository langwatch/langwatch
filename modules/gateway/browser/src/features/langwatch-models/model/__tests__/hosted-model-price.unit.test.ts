/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import {
  LANGWATCH_HOSTED_MODELS,
  type LangWatchHostedModel,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { hostedModelPriceText } from "../hosted-model-price.ts";

const BASE = LANGWATCH_HOSTED_MODELS[0]!;
const priced = (listedPrice: LangWatchHostedModel["listedPrice"]): LangWatchHostedModel => ({
  ...BASE,
  listedPrice,
});

describe("given a listed price", () => {
  /** @scenario "A price that is an average says it is an average" */
  it("words a flat token price with its exact input price and free output", () => {
    const model = priced({
      unit: "tokens",
      inputUsdPer1M: 0.055,
      outputUsdPer1M: 0,
      isAverage: false,
    });
    expect(hostedModelPriceText({ model })).toBe("0.055 USD per 1M input tokens, output free");
  });

  /** @scenario "A price that is an average says it is an average" */
  it("words a flat token price with a paid output", () => {
    const model = priced({
      unit: "tokens",
      inputUsdPer1M: 0.1,
      outputUsdPer1M: 0.4,
      isAverage: false,
    });
    expect(hostedModelPriceText({ model })).toBe(
      "0.10 USD per 1M input tokens, 0.40 USD per 1M output tokens",
    );
  });

  /** @scenario "A price that is an average says it is an average" */
  it("says average where the price is an average", () => {
    const model = priced({
      unit: "tokens",
      inputUsdPer1M: 0.13,
      outputUsdPer1M: 0.65,
      isAverage: true,
    });
    expect(hostedModelPriceText({ model })).toBe(
      "About 0.13 / 0.65 USD, average per 1M input / output tokens",
    );
  });

  /** @scenario "A price that is an average says it is an average" */
  it("words a price per million characters", () => {
    expect(hostedModelPriceText({ model: priced({ unit: "characters", usdPer1M: 0.5 }) })).toBe(
      "0.50 USD per 1M characters",
    );
  });
});
