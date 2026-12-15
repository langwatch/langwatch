/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import {
  LANGWATCH_HOSTED_MODELS,
  langWatchHostedListedPriceSchema,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { hostedModelPriceOf } from "../hosted-model-price.ts";

const TODAY = "2026-12-15";

/** Invented amounts, sizes and days, so a figure written into the page would not pass. */
const TIERED = langWatchHostedListedPriceSchema.parse({
  unit: "tokens",
  inputUsdPer1M: 0.1,
  outputUsdPer1M: 0,
  isAverage: true,
  tiers: [
    { belowInputTokens: 2000, inputUsdPer1M: 0.1, routePricingVersion: "v1" },
    { belowInputTokens: 50_000, inputUsdPer1M: 0.7, routePricingVersion: "v1" },
    { inputUsdPer1M: 3.25, chargedFrom: "2028-03-09" },
  ],
});

describe("given a listed price with one amount", () => {
  /** @scenario "A price says what it is per and whether output is included" */
  it("says output is included where the output price is zero", () => {
    expect(
      hostedModelPriceOf({
        price: { unit: "tokens", inputUsdPer1M: 0.0546, outputUsdPer1M: 0, isAverage: false },
        today: TODAY,
      }),
    ).toEqual({
      amounts: [{ amount: "0.0546 USD" }],
      per: "Per 1M input tokens, output included",
    });
  });

  /** @scenario "A price that is an average says it is an average" */
  it("says average where the price is an average", () => {
    expect(
      hostedModelPriceOf({
        price: { unit: "tokens", inputUsdPer1M: 0.4, outputUsdPer1M: 0, isAverage: true },
        today: TODAY,
      }),
    ).toEqual({
      amounts: [{ amount: "0.40 USD" }],
      per: "Average per 1M input tokens, output included",
    });
  });

  /** @scenario "A price says what it is per and whether output is included" */
  it("gives the output price where output is charged", () => {
    expect(
      hostedModelPriceOf({
        price: { unit: "tokens", inputUsdPer1M: 0.1, outputUsdPer1M: 0.4, isAverage: false },
        today: TODAY,
      }).per,
    ).toBe("Per 1M input tokens, plus 0.40 USD per 1M output tokens");
  });

  /** @scenario "A price says what it is per and whether output is included" */
  it("words a price per million characters", () => {
    expect(
      hostedModelPriceOf({ price: { unit: "characters", usdPer1M: 0.5 }, today: TODAY }),
    ).toEqual({ amounts: [{ amount: "0.50 USD" }], per: "Per 1M characters" });
  });
});

describe("given a listed price by input size", () => {
  /** @scenario "A price by input size shows each size's price" */
  it("gives each step its amount and the sizes it covers, read from the list", () => {
    const { amounts, per } = hostedModelPriceOf({ price: TIERED, today: TODAY });

    expect(amounts.map(({ amount, covers }) => [amount, covers])).toEqual([
      ["0.10 USD", "under 2,000 input tokens"],
      ["0.70 USD", "from 2,000, under 50,000 input tokens"],
      ["3.25 USD", "from 50,000 input tokens"],
    ]);
    expect(per).toBe("Average per 1M input tokens, output included");
  });

  /** @scenario "A price not charged yet says when it starts" */
  it("says the day a later price starts and that such a call costs less until then", () => {
    const starts = (today: string) =>
      hostedModelPriceOf({ price: TIERED, today }).amounts.map(({ starts: note }) => note);

    const note = "Starts 9 March 2028. Costs less until then.";
    expect(starts(TODAY)).toEqual([undefined, undefined, note]);
    expect(starts("2028-03-08")).toEqual([undefined, undefined, note]);
  });

  /** @scenario "A price not charged yet says when it starts" */
  it("says nothing of the start from that day on", () => {
    const { amounts } = hostedModelPriceOf({ price: TIERED, today: "2028-03-09" });

    expect(amounts.every(({ starts }) => starts === undefined)).toBe(true);
  });
});

describe("given the hosted models", () => {
  /** @scenario "A price by input size shows each size's price" */
  it("shows as many amounts as the list has prices for each model", () => {
    for (const { listedPrice } of LANGWATCH_HOSTED_MODELS) {
      const steps = listedPrice.unit === "tokens" ? (listedPrice.tiers?.length ?? 1) : 1;
      expect(hostedModelPriceOf({ price: listedPrice, today: TODAY }).amounts).toHaveLength(steps);
    }
  });
});
