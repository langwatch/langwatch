/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { hostedModelPriceText } from "../hosted-model-price.ts";

describe("given each hosted model's listed price", () => {
  /** @scenario "A price that is an average says it is an average" */
  it("words it per model, in plain words", () => {
    expect(LANGWATCH_HOSTED_MODELS.map((model) => hostedModelPriceText({ model }))).toEqual([
      "0.055 USD per 1M input tokens, output free",
      "About 0.13 / 0.65 USD, average per 1M input / output tokens",
      "About 0.13 / 0.65 USD, average per 1M input / output tokens",
      "0.50 USD per 1M characters",
    ]);
  });
});
