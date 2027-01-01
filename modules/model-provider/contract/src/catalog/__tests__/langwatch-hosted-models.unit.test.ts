/**
 * LangWatch's own models as one list: ids, aliases, listed prices and what the gateway offers.
 * @see modules/model-provider/specs/langwatch-hosted-models-catalogue.feature
 */
import { describe, expect, it } from "vitest";

import { modelSelectorOptions } from "../../model-options.ts";
import {
  findLangWatchHostedModel,
  LANGWATCH_EVALS_LISTED_ROUTE_PRICING_VERSION,
  LANGWATCH_HOSTED_MODELS,
  LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
  langWatchHostedListedPriceSchema,
  type LangWatchHostedModel,
} from "../decision-models.ts";

const HOSTED_IDS = [
  "langwatch/instant-preview",
  "langwatch/evals-preview",
  "langwatch/judge-preview",
  "langwatch/pii-redaction-1",
];

const EVALS_USD_UNDER_8K = 0.073;
const EVALS_USD_FROM_8K = 0.27;
const JUDGE_USD_UNDER_8K = 0.35;
const JUDGE_USD_FROM_8K = 0.2;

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
    expect(hosted("langwatch/pii-redaction-1")?.listedPrice).toEqual({
      unit: "characters",
      usdPer1M: 0.5,
    });
  });

  /** @scenario "Evals is listed at two prices, split at 8,000 input tokens" */
  it("lists Evals at one price under 8,000 input tokens and one from 8,000, output included", () => {
    expect(hosted("langwatch/evals-preview")?.listedPrice).toEqual({
      unit: "tokens",
      inputUsdPer1M: EVALS_USD_UNDER_8K,
      outputUsdPer1M: 0,
      isAverage: true,
      tiers: [
        {
          belowInputTokens: 8000,
          inputUsdPer1M: EVALS_USD_UNDER_8K,
          routePricingVersion: LANGWATCH_EVALS_LISTED_ROUTE_PRICING_VERSION,
        },
        {
          inputUsdPer1M: EVALS_USD_FROM_8K,
          routePricingVersion: LANGWATCH_EVALS_LISTED_ROUTE_PRICING_VERSION,
        },
      ],
    });
  });

  /** @scenario "Judge is listed at two prices, split at 8,000 input tokens" */
  it("lists Judge at one price under 8,000 input tokens and one from 8,000, output included", () => {
    expect(hosted("langwatch/judge-preview")?.listedPrice).toEqual({
      unit: "tokens",
      inputUsdPer1M: JUDGE_USD_UNDER_8K,
      outputUsdPer1M: 0,
      isAverage: true,
      tiers: [
        {
          belowInputTokens: 8000,
          inputUsdPer1M: JUDGE_USD_UNDER_8K,
          routePricingVersion: LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
        },
        {
          inputUsdPer1M: JUDGE_USD_FROM_8K,
          routePricingVersion: LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
        },
      ],
    });
  });

  /** @scenario "Judge is listed at two prices, split at 8,000 input tokens" */
  it("puts 8,000 input tokens on the second Judge tier, not the first", () => {
    const price = hosted("langwatch/judge-preview")?.listedPrice;
    const tiers = price?.unit === "tokens" ? (price.tiers ?? []) : [];
    const rateFor = (inputTokens: number) =>
      tiers.find(
        (tier) => tier.belowInputTokens === undefined || inputTokens < tier.belowInputTokens,
      )?.inputUsdPer1M;
    expect(rateFor(7999)).toBe(JUDGE_USD_UNDER_8K);
    expect(rateFor(8000)).toBe(JUDGE_USD_FROM_8K);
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

  /** @scenario "A tiered average names where each step comes from" */
  it("refuses one route pricing version for every tier, or an average tier naming no source", () => {
    const judge = { unit: "tokens", inputUsdPer1M: 0.24, outputUsdPer1M: 0, isAverage: true };
    const lower = { belowInputTokens: 8000, inputUsdPer1M: 0.24, routePricingVersion: "v1" };
    const larger = { inputUsdPer1M: 1.57, chargedFrom: "2028-03-09" };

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
  it("marks Evals and Judge as averages, naming the route pricing of each step", () => {
    const evals = hosted("langwatch/evals-preview")?.listedPrice;
    const judge = hosted("langwatch/judge-preview")?.listedPrice;

    expect(evals).toMatchObject({ unit: "tokens", isAverage: true });
    expect(judge).toMatchObject({ unit: "tokens", isAverage: true });
    expect(evals).not.toHaveProperty("routePricingVersion");
    expect(
      evals?.unit === "tokens" ? evals.tiers?.map((tier) => tier.routePricingVersion) : undefined,
    ).toEqual([
      LANGWATCH_EVALS_LISTED_ROUTE_PRICING_VERSION,
      LANGWATCH_EVALS_LISTED_ROUTE_PRICING_VERSION,
    ]);
    expect(judge).not.toHaveProperty("routePricingVersion");
    expect(
      judge?.unit === "tokens" ? judge.tiers?.map((tier) => tier.routePricingVersion) : undefined,
    ).toEqual([
      LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
      LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
    ]);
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
