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
      routePricingVersion: LANGWATCH_JUDGE_LISTED_ROUTE_PRICING_VERSION,
      tiers: [{ belowInputTokens: 8000, inputUsdPer1M: 0.24 }, { inputUsdPer1M: 1.57 }],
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
    const refused = [
      [{ belowInputTokens: 8000, inputUsdPer1M: 0.24 }],
      [
        { belowInputTokens: 8000, inputUsdPer1M: 0.24 },
        { belowInputTokens: 9000, inputUsdPer1M: 1 },
      ],
      [
        { belowInputTokens: 8000, inputUsdPer1M: 0.24 },
        { belowInputTokens: 4000, inputUsdPer1M: 1 },
        { inputUsdPer1M: 2 },
      ],
      [{ belowInputTokens: 8000, inputUsdPer1M: 0.3 }, { inputUsdPer1M: 1.57 }],
    ];
    for (const tiers of refused) {
      expect(langWatchHostedListedPriceSchema.validate({ ...judge, tiers })).toBe(false);
    }
  });

  /** @scenario "The old Instant id still resolves to the current one" */
  it("resolves the old Instant id to LangWatch Instant (preview)", () => {
    expect(findLangWatchHostedModel("langwatch/instant-evals")?.id).toBe(
      "langwatch/instant-preview",
    );
  });

  /** @scenario "Evals and Judge listed prices name the route pricing they average" */
  it("marks Evals and Judge as averages, each naming the route pricing version it came from", () => {
    for (const id of ["langwatch/evals-preview", "langwatch/judge-preview"]) {
      const price = hosted(id)?.listedPrice;

      expect(price, id).toMatchObject({ unit: "tokens", isAverage: true });
      expect(price?.unit === "tokens" ? price.routePricingVersion : undefined, id).toEqual(
        expect.stringMatching(/\S/),
      );
    }
  });

  /** @scenario "Only the models a public call can reach are offered on the gateway" */
  it("offers Instant, Evals and PII on the gateway and not Judge", () => {
    const offered = LANGWATCH_HOSTED_MODELS.filter((model) => model.offeredOnGateway).map(
      (model) => model.id,
    );

    expect(offered).toEqual([
      "langwatch/instant-preview",
      "langwatch/evals-preview",
      "langwatch/pii-redaction-1",
    ]);
    expect(hosted("langwatch/judge-preview")?.offeredOnGateway).toBe(false);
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
