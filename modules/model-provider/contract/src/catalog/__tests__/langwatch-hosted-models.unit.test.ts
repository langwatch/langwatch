/**
 * LangWatch's own models as one list: ids, aliases, listed prices and what the gateway offers.
 * @see modules/model-provider/specs/langwatch-hosted-models-catalogue.feature
 */
import { describe, expect, it } from "vitest";

import { modelSelectorOptions } from "../../model-options.ts";
import {
  findLangWatchHostedModel,
  LANGWATCH_HOSTED_MODELS,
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
    for (const id of ["langwatch/evals-preview", "langwatch/judge-preview"]) {
      expect(hosted(id)?.listedPrice, id).toMatchObject({
        unit: "tokens",
        inputUsdPer1M: 0.13,
        outputUsdPer1M: 0.65,
        isAverage: true,
      });
    }
    expect(hosted("langwatch/pii-redaction-1")?.listedPrice).toEqual({
      unit: "characters",
      usdPer1M: 0.5,
    });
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
