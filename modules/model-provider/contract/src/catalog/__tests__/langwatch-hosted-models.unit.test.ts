/**
 * LangWatch's own models as one list: ids, aliases, listed prices and what the gateway offers.
 * @see modules/model-provider/specs/langwatch-hosted-models-catalogue.feature
 */
import { describe, expect, it } from "vitest";

import { modelSelectorOptions } from "../../model-options.ts";
import {
  findLangWatchHostedModel,
  LANGWATCH_HOSTED_MODELS,
  LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
  langWatchHostedListedPriceSchema,
  getLangWatchListedCallUsd,
  type LangWatchHostedModel,
} from "../decision-models.ts";

const HOSTED_IDS = [
  "langwatch/instant-preview",
  "langwatch/evals-preview",
  "langwatch/judge-preview",
  "langwatch/pii-redaction-1",
];

function hosted(id: string): LangWatchHostedModel | undefined {
  return LANGWATCH_HOSTED_MODELS.find((model) => model.id === id);
}

describe("given the hosted model list", () => {
  /** @scenario "The hosted list holds the four LangWatch models" */
  it("holds the four LangWatch models in order, each labelled, described and priced", () => {
    expect(LANGWATCH_HOSTED_MODELS.map((model) => model.id)).toEqual(HOSTED_IDS);
    for (const model of LANGWATCH_HOSTED_MODELS) {
      expect(model.label, model.id).not.toBe("");
      expect(model.description, model.id).not.toBe("");
      expect(model.listedPrice, model.id).toBeDefined();
    }
  });

  /** @scenario "The listed prices are the reviewed prices" */
  it("lists the reviewed prices", () => {
    expect(hosted("langwatch/instant-preview")?.listedPrice).toMatchObject({
      unit: "tokens",
      inputUsdPer1M: 0.0546,
      outputUsdPer1M: 0,
    });
    expect(hosted("langwatch/evals-preview")?.listedPrice).toEqual({
      unit: "tokens",
      inputUsdPer1M: 0.37,
      outputUsdPer1M: 0,
      isAverage: true,
      routePricingVersion: LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
    });
    expect(hosted("langwatch/pii-redaction-1")?.listedPrice).toEqual({
      unit: "characters",
      usdPer1M: 0.5,
    });
  });

  /** @scenario "Judge is listed at two prices, split at 8,000 input tokens" */
  it("lists Judge at 0.24 under 8,000 input tokens and 1.57 from 8,000, output included", () => {
    expect(hosted("langwatch/judge-preview")?.listedPrice).toEqual({
      unit: "tokens",
      inputUsdPer1M: 0.24,
      outputUsdPer1M: 0,
      isAverage: true,
      tiers: [
        {
          belowInputTokens: 8000,
          inputUsdPer1M: 0.24,
          routePricingVersion: LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
        },
        { inputUsdPer1M: 1.57, chargedFrom: "2027-01-01" },
      ],
    });
  });

  /** @scenario "Judge is listed at two prices, split at 8,000 input tokens" */
  it("puts 8,000 input tokens on the higher Judge tier, not the lower", () => {
    const price = hosted("langwatch/judge-preview")?.listedPrice;
    const tiers = price?.unit === "tokens" ? (price.tiers ?? []) : [];
    const rateFor = (inputTokens: number) =>
      tiers.find(
        (tier) => tier.belowInputTokens === undefined || inputTokens < tier.belowInputTokens,
      )?.inputUsdPer1M;
    expect(rateFor(7999)).toBe(0.24);
    expect(rateFor(8000)).toBe(1.57);
  });

  it("prices one call at the tier its size falls in, and no model priced by the character", () => {
    const price = hosted("langwatch/judge-preview")?.listedPrice;
    const [small, large] = price?.unit === "tokens" ? (price.tiers ?? []) : [];
    const callUsd = (id: string, inputTokens: number) =>
      getLangWatchListedCallUsd({ id, inputTokens });

    expect(callUsd("langwatch/judge-preview", 2_000)).toBeCloseTo(
      (small?.inputUsdPer1M ?? 0) * 0.002,
    );
    expect(callUsd("langwatch/judge-preview", 8_000)).toBeCloseTo(
      (large?.inputUsdPer1M ?? 0) * 0.008,
    );
    expect(() => callUsd("langwatch/pii-redaction-1", 2_000)).toThrow(/price per token/);
    expect(() => callUsd("openai/gpt-6-luna", 2_000)).toThrow(/price per token/);
  });

  /** @scenario "Every listed price reads as the listed price shape" */
  it("parses every listed price with the listed price schema", () => {
    for (const model of LANGWATCH_HOSTED_MODELS) {
      expect(langWatchHostedListedPriceSchema.parse(model.listedPrice), model.id).toEqual(
        model.listedPrice,
      );
    }
  });

  /** @scenario "Every listed price reads as the listed price shape" */
  it("refuses tiers that do not rise to one unbounded tier, or that start at another price", () => {
    const judge = { unit: "tokens", inputUsdPer1M: 0.24, outputUsdPer1M: 0, isAverage: true };
    const v = { routePricingVersion: "v1" };
    const refused = [
      [{ belowInputTokens: 8000, inputUsdPer1M: 0.24, ...v }],
      [
        { belowInputTokens: 8000, inputUsdPer1M: 0.24, ...v },
        { belowInputTokens: 9000, inputUsdPer1M: 1, ...v },
      ],
      [
        { belowInputTokens: 8000, inputUsdPer1M: 0.24, ...v },
        { belowInputTokens: 4000, inputUsdPer1M: 1, ...v },
        { inputUsdPer1M: 2, ...v },
      ],
      [
        { belowInputTokens: 8000, inputUsdPer1M: 0.3, ...v },
        { inputUsdPer1M: 1.57, ...v },
      ],
    ];
    for (const tiers of refused) {
      expect(langWatchHostedListedPriceSchema.validate({ ...judge, tiers })).toBe(false);
    }
  });

  /** @scenario "Judge's price from 8,000 input tokens is listed ahead of 1 January" */
  it("lists Judge's price from 8,000 input tokens ahead of 1 January, with no route pricing version", () => {
    const price = hosted("langwatch/judge-preview")?.listedPrice;
    const larger = price?.unit === "tokens" ? price.tiers?.at(-1) : undefined;

    expect(larger).toEqual({ inputUsdPer1M: 1.57, chargedFrom: "2027-01-01" });
    expect(larger).not.toHaveProperty("routePricingVersion");
  });

  /** @scenario "Judge's price from 8,000 input tokens is listed ahead of 1 January" */
  it("refuses one route pricing version for every tier, or an average tier naming no source", () => {
    const judge = { unit: "tokens", inputUsdPer1M: 0.24, outputUsdPer1M: 0, isAverage: true };
    const lower = { belowInputTokens: 8000, inputUsdPer1M: 0.24, routePricingVersion: "v1" };
    const larger = { inputUsdPer1M: 1.57, chargedFrom: "2027-01-01" };

    expect(langWatchHostedListedPriceSchema.validate({ ...judge, tiers: [lower, larger] })).toBe(
      true,
    );
    for (const price of [
      { ...judge, routePricingVersion: "v1", tiers: [lower, larger] },
      { ...judge, tiers: [lower, { inputUsdPer1M: 1.57 }] },
      { ...judge, tiers: [lower, { ...larger, routePricingVersion: "v1" }] },
    ]) {
      expect(langWatchHostedListedPriceSchema.validate(price)).toBe(false);
    }
  });

  /** @scenario "The old Instant id still resolves to the current one" */
  it("resolves the old Instant id to LangWatch Instant (preview)", () => {
    expect(findLangWatchHostedModel("langwatch/instant-evals")?.id).toBe(
      "langwatch/instant-preview",
    );
  });

  /** @scenario "Evals and Judge listed prices name the route pricing they average" */
  it("marks Evals and Judge as averages, naming the route pricing only where it came from", () => {
    const evals = hosted("langwatch/evals-preview")?.listedPrice;
    const judge = hosted("langwatch/judge-preview")?.listedPrice;

    expect(evals).toMatchObject({ unit: "tokens", isAverage: true });
    expect(judge).toMatchObject({ unit: "tokens", isAverage: true });
    expect(evals?.unit === "tokens" ? evals.routePricingVersion : undefined).toEqual(
      expect.stringMatching(/\S/),
    );
    expect(judge).not.toHaveProperty("routePricingVersion");
    expect(judge?.unit === "tokens" ? judge.tiers?.[0]?.routePricingVersion : undefined).toBe(
      LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
    );
  });

  /** @scenario "Every model a public call can reach is offered on the gateway" */
  it("offers Instant, Evals, Judge and PII on the gateway", () => {
    const offered = LANGWATCH_HOSTED_MODELS.filter((model) => model.offeredOnGateway).map(
      (model) => model.id,
    );

    expect(offered).toEqual([
      "langwatch/instant-preview",
      "langwatch/evals-preview",
      "langwatch/judge-preview",
      "langwatch/pii-redaction-1",
    ]);
  });
});

describe("given the chat model picker options", () => {
  /** @scenario "The hosted models never appear in the chat model pickers" */
  it("lists none of the four hosted models", () => {
    const hostedIds = LANGWATCH_HOSTED_MODELS.flatMap((model) => [model.id, ...model.aliases]);
    const chatIds = modelSelectorOptions
      .filter((option) => option.mode === "chat")
      .map((option) => option.value);

    expect(hostedIds).toEqual(expect.arrayContaining(HOSTED_IDS));
    expect(chatIds.filter((id) => hostedIds.includes(id))).toEqual([]);
  });
});
