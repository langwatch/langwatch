import { describe, expect, it } from "vitest";

import { findModelById } from "../catalog/model-catalog.ts";
import { getStaticModelCostRates } from "../catalog/static-model-costs.ts";
import { computeCost, estimateModelCost } from "../model-cost.ts";
import type { ModelCostRate } from "../model-provider.ts";

const HAIKU = "claude-haiku-5-5";
const BASE = {
  input: 1e-7,
  output: 5e-7,
  cacheRead: 1e-8,
  cacheWrite: 1.25e-7,
  cacheWrite1h: 2e-7,
};
const LONG = {
  input: 5e-7,
  output: 2.5e-6,
  cacheRead: 5e-8,
  cacheWrite: 6.25e-7,
  cacheWrite1h: 1e-6,
};

/** A fixed copy of the rule, so a price change in the catalogue does not move these sums. */
const HAIKU_RATE: ModelCostRate = {
  model: `anthropic/${HAIKU}`,
  regex: `^(anthropic/)?${HAIKU}$`,
  inputCostPerToken: BASE.input,
  outputCostPerToken: BASE.output,
  cacheReadCostPerToken: BASE.cacheRead,
  cacheCreationCostPerToken: BASE.cacheWrite,
  cacheCreation1hCostPerToken: BASE.cacheWrite1h,
  tiers: [
    {
      promptTokensAbove: 100_000,
      inputCostPerToken: LONG.input,
      outputCostPerToken: LONG.output,
      cacheReadCostPerToken: LONG.cacheRead,
      cacheCreationCostPerToken: LONG.cacheWrite,
      cacheCreation1hCostPerToken: LONG.cacheWrite1h,
    },
  ],
};

function priceHaiku(usage: {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
}): number {
  return estimateModelCost(
    {
      model: HAIKU,
      promptTokens: usage.input,
      completionTokens: usage.output,
      attrs: {
        "gen_ai.usage.cache_read.input_tokens": usage.cacheRead ?? 0,
        "gen_ai.usage.cache_creation.input_tokens": usage.cacheWrite ?? 0,
        "gen_ai.usage.cache_creation_1h.input_tokens": usage.cacheWrite1h ?? 0,
      },
    },
    [HAIKU_RATE],
  );
}

function priceUnder(rate: ModelCostRate, usage: { input: number; cacheRead?: number }): number {
  return (
    computeCost({
      rate,
      inputTokens: usage.input,
      outputTokens: 0,
      cacheReadTokens: usage.cacheRead ?? 0,
      cacheCreationTokens: 0,
      cacheCreation1hTokens: 0,
      inputAudioTokens: 0,
      outputAudioTokens: 0,
    }) ?? 0
  );
}

describe("long-context tiers", () => {
  describe("given Claude Haiku 5.5's rates with a long-context tier", () => {
    /** @scenario "A prompt at or under the threshold is priced at the base rates" */
    it("prices a prompt of exactly 100,000 tokens at the base rates", () => {
      const cost = priceHaiku({
        input: 2_000,
        output: 1_000,
        cacheRead: 90_000,
        cacheWrite: 8_000,
      });

      expect(cost).toBeCloseTo(
        2_000 * BASE.input +
          1_000 * BASE.output +
          90_000 * BASE.cacheRead +
          8_000 * BASE.cacheWrite,
        12,
      );
    });

    /** @scenario "A prompt over the threshold prices every token at the long-context rates" */
    it("prices every bucket of a 150,000-token prompt at the long-context rates", () => {
      const usage = {
        input: 2_000,
        output: 1_000,
        cacheRead: 140_000,
        cacheWrite: 8_000,
        cacheWrite1h: 3_000,
      };
      const atRates = (rates: typeof BASE): number =>
        usage.input * rates.input +
        usage.output * rates.output +
        usage.cacheRead * rates.cacheRead +
        usage.cacheWrite1h * rates.cacheWrite1h +
        (usage.cacheWrite - usage.cacheWrite1h) * rates.cacheWrite;

      const cost = priceHaiku(usage);

      expect(cost).toBeCloseTo(atRates(LONG), 12);
      expect(cost / atRates(BASE)).toBeCloseTo(5, 9);
    });

    /** @scenario "Cache reads and writes count towards the prompt size" */
    it("crosses the threshold on a cache write alone, five-minute or hour-long", () => {
      const fiveMinute = priceHaiku({
        input: 2_000,
        output: 0,
        cacheRead: 90_000,
        cacheWrite: 8_001,
      });
      const hourLong = priceHaiku({
        input: 2_000,
        output: 0,
        cacheRead: 90_000,
        cacheWrite: 8_001,
        cacheWrite1h: 8_001,
      });

      expect(fiveMinute).toBeCloseTo(
        2_000 * LONG.input + 90_000 * LONG.cacheRead + 8_001 * LONG.cacheWrite,
        12,
      );
      expect(hourLong).toBeCloseTo(
        2_000 * LONG.input + 90_000 * LONG.cacheRead + 8_001 * LONG.cacheWrite1h,
        12,
      );
    });
  });

  describe("given a rate with tiers", () => {
    const tiered: ModelCostRate = {
      model: "acme/tiered",
      regex: "^acme/tiered$",
      inputCostPerToken: 1e-6,
      outputCostPerToken: 4e-6,
      cacheReadCostPerToken: 1e-7,
      tiers: [
        { promptTokensAbove: 32_000, inputCostPerToken: 2e-6, outputCostPerToken: 8e-6 },
        { promptTokensAbove: 256_000, inputCostPerToken: 3e-6, cacheReadCostPerToken: 3e-7 },
      ],
    };

    /** @scenario "Cache reads and writes count towards the prompt size" */
    it("counts cache reads towards the prompt size", () => {
      const cost = priceUnder(tiered, { input: 1_000, cacheRead: 120_000 });

      expect(cost).toBeCloseTo(1_000 * 2e-6 + 120_000 * 1e-7, 12);
    });

    /** @scenario "The highest tier the prompt passes applies" */
    it("prices each prompt size at the highest tier it passes", () => {
      expect(priceUnder(tiered, { input: 10_000 })).toBeCloseTo(10_000 * 1e-6, 12);
      expect(priceUnder(tiered, { input: 100_000 })).toBeCloseTo(100_000 * 2e-6, 12);
      expect(priceUnder(tiered, { input: 300_000 })).toBeCloseTo(300_000 * 3e-6, 12);
    });

    /** @scenario "A tier that names no rate for a bucket keeps the base rate for it" */
    it("keeps the base cache read rate when the tier names none", () => {
      const cost = priceUnder(tiered, { input: 50_000, cacheRead: 10_000 });

      expect(cost).toBeCloseTo(50_000 * 2e-6 + 10_000 * 1e-7, 12);
    });
  });

  /** @scenario "A project's own cost rule prices flat" */
  it("prices a custom-rated tiered model flat, whatever the prompt size", () => {
    const cost = estimateModelCost(
      {
        model: HAIKU,
        promptTokens: 150_000,
        completionTokens: 1_000,
        attrs: {
          "langwatch.model.inputCostPerToken": 1e-7,
          "langwatch.model.outputCostPerToken": 5e-7,
        },
      },
      getStaticModelCostRates(),
    );

    expect(cost).toBeCloseTo(150_000 * 1e-7 + 1_000 * 5e-7, 12);
  });
});

describe("the committed catalogue", () => {
  /** @scenario "The committed catalogue prices Claude Haiku 5.5's long context" */
  it("gives Claude Haiku 5.5's cost rule the long-context tier of its entry", () => {
    const id = "anthropic/claude-haiku-5-5";
    const [tier] = findModelById(id)[0]?.pricing.tiers ?? [];
    const haiku = getStaticModelCostRates().find((rate) => rate.model === id);

    expect(tier?.inputCostPerToken).toBeGreaterThan(haiku!.inputCostPerToken!);
    expect(haiku?.tiers?.[0]).toMatchObject({
      promptTokensAbove: tier!.promptTokensAbove,
      inputCostPerToken: tier!.inputCostPerToken,
      outputCostPerToken: tier!.outputCostPerToken,
      cacheReadCostPerToken: tier!.inputCacheReadPerToken,
      cacheCreationCostPerToken: tier!.inputCacheWritePerToken,
      cacheCreation1hCostPerToken: tier!.inputCacheWrite1hPerToken,
    });
  });
});
