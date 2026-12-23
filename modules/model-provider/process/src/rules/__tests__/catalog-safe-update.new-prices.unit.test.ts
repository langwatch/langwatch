import type { LLMModelPricing } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { auditCatalog } from "../catalog-price-audit.rules.ts";
import { settleCatalog } from "../catalog-safe-update.rules.ts";
import { renderCatalogUpdateMarkdown } from "../catalog-update-report.rules.ts";
import { catalogOf, model, settleOne, UNPRICED } from "./catalog-safe-update.fixture.ts";

/** Rates that price some calls to a model, but not its ordinary tokens. */
const PARTIAL_RATES: [kind: string, rate: Partial<LLMModelPricing>][] = [
  ["web search", { webSearchCostPerQuery: 0.01 }],
  ["long prompt", { tiers: [{ promptTokensAbove: 200_000, inputCostPerToken: 2e-6 }] }],
];

describe("settleCatalog, a new model without a usable price", () => {
  /** @scenario "A new model that comes without a price is left out and reported" */
  it("leaves it out and reports it, while a priced new model is added", () => {
    const { models, update } = settleCatalog({
      previous: catalogOf(model("openai/gpt-5")),
      generated: catalogOf(
        model("openai/gpt-5"),
        model("gemini/lyria-4", UNPRICED),
        model("qwen/qwen4"),
      ),
      overlay: {},
    });

    expect(Object.keys(models)).toEqual(["openai/gpt-5", "qwen/qwen4"]);
    expect(update.leftOut).toEqual([{ modelId: "gemini/lyria-4", pricedAs: undefined }]);
    expect(update.added).toEqual(["qwen/qwen4"]);
  });

  /** @scenario "The report names the shorter sibling a left out model is priced as" */
  it("names the priced sibling its id starts with, from the catalog or the overlay", () => {
    const { update } = settleCatalog({
      previous: catalogOf(model("gemini/gemini-4")),
      generated: catalogOf(
        model("gemini/gemini-4"),
        model("gemini/gemini-4-song", UNPRICED),
        model("mistralai/devstral-2-song", UNPRICED),
      ),
      overlay: catalogOf(model("mistralai/devstral-2")),
    });

    expect(update.leftOut).toEqual([
      { modelId: "gemini/gemini-4-song", pricedAs: "gemini/gemini-4" },
      { modelId: "mistralai/devstral-2-song", pricedAs: "mistralai/devstral-2" },
    ]);
  });

  /** @scenario "A model already in the catalogue without a price stays there" */
  it("keeps a model the catalog already has at zero", () => {
    const catalog = catalogOf(model("gemini/lyria-3-pro-preview", UNPRICED));
    const { models, update } = settleCatalog({
      previous: catalog,
      generated: catalog,
      overlay: {},
    });

    expect(models).toEqual(catalog);
    expect(update.leftOut).toEqual([]);
  });

  /** @scenario "A new model with only a web search or long prompt rate is added" */
  it.each(PARTIAL_RATES)(
    "adds a model whose only rate is a %s rate, and the audit names it",
    (_kind, rate) => {
      const id = "qwen/qwen4";
      const entry = model(id, { ...UNPRICED, ...rate });
      const { models, update } = settleCatalog({
        previous: {},
        generated: catalogOf(entry),
        overlay: {},
      });

      expect(models).toEqual({ [id]: entry });
      expect(update.leftOut).toEqual([]);
      expect(auditCatalog({ overlay: {}, generated: models, upstream: {} }).unpriced).toEqual([id]);
    },
  );

  it("leaves out a model whose long prompt tier has no rate above zero", () => {
    const tiers = [{ promptTokensAbove: 200_000, inputCostPerToken: 0 }];
    const { models } = settleCatalog({
      previous: {},
      generated: catalogOf(model("qwen/qwen4", { ...UNPRICED, tiers })),
      overlay: {},
    });
    expect(models).toEqual({});
  });

  it("adds a new router, whose price is a negative marker", () => {
    const router = model("nvidia/switchyard", { inputCostPerToken: -1, outputCostPerToken: -1 });
    const { models } = settleCatalog({
      previous: {},
      generated: catalogOf(router),
      overlay: {},
    });
    expect(Object.keys(models)).toEqual(["nvidia/switchyard"]);
  });
});

describe("settleCatalog, a model that had no price", () => {
  /** @scenario "A model that gains a price is reported as good news" */
  it.each([
    ["a zero price", UNPRICED],
    ["a router marker", { inputCostPerToken: -1, outputCostPerToken: -1 }],
  ])("takes the new price of a model with %s and names it", (_was, before) => {
    const id = "gemini/lyria-3-pro-preview";
    const { pricing, update } = settleOne({ id, before, after: {} });

    expect(pricing).toEqual(model(id).pricing);
    expect(update.nowPriced).toEqual([id]);
    expect(renderCatalogUpdateMarkdown(update)).toContain(
      `### Now has a price (1)\n\nIf one of these is on a list of known unpriced models, its line there can go.\n\n- \`${id}\``,
    );
  });

  it("does not name a model that had a price, still has none, or is new", () => {
    const { update } = settleCatalog({
      previous: catalogOf(model("openai/gpt-5"), model("gemini/lyria-3", UNPRICED)),
      generated: catalogOf(
        model("openai/gpt-5", { inputCostPerToken: 1.5e-6 }),
        model("gemini/lyria-3", UNPRICED),
        model("qwen/qwen4"),
      ),
      overlay: {},
    });
    expect(update.nowPriced).toEqual([]);
  });
});

describe("settleCatalog, a new rate on a model that already had a price", () => {
  const id = "openai/gpt-7";
  const tier = { promptTokensAbove: 200_000, inputCostPerToken: 2e-6 };

  /** @scenario "A new rate on a model that already had a price is taken and reported" */
  it("takes a new price field and a new long prompt tier, and names both", () => {
    const after = { webSearchCostPerQuery: 0.01, tiers: [tier] };
    const { pricing, update } = settleOne({ id, before: {}, after });

    expect(pricing).toEqual(model(id, after).pricing);
    expect(update.newRates).toEqual([
      { modelId: id, field: "webSearchCostPerQuery", rate: 0.01 },
      { modelId: id, field: "inputCostPerToken", promptTokensAbove: 200_000, rate: 2e-6 },
    ]);
    expect(renderCatalogUpdateMarkdown(update)).toContain(
      `### New rates on models that already had a price (1)\n\n- \`${id}\`: web search $0.01 per query, input above 200000 tokens $2`,
    );
  });

  it("names a rate that was zero, and one added to a tier the model already had", () => {
    const { update } = settleOne({
      id,
      before: { inputCacheReadPerToken: 0, tiers: [tier] },
      after: { inputCacheReadPerToken: 1e-7, tiers: [{ ...tier, outputCostPerToken: 6e-6 }] },
    });
    expect(update.newRates).toEqual([
      { modelId: id, field: "inputCacheReadPerToken", rate: 1e-7 },
      { modelId: id, field: "outputCostPerToken", promptTokensAbove: 200_000, rate: 6e-6 },
    ]);
  });

  it("names the token prices a model with only a web search price gains", () => {
    const webSearch = { webSearchCostPerQuery: 0.01 };
    const before = { ...UNPRICED, ...webSearch };
    const { update } = settleOne({ id, before, after: webSearch });

    expect(update.nowPriced).toEqual([]);
    expect(update.newRates.map(({ field }) => field)).toEqual([
      "inputCostPerToken",
      "outputCostPerToken",
    ]);
  });

  it("names both sides when the threshold of a tier moves", () => {
    const moved = { ...tier, promptTokensAbove: 272_000 };
    const { pricing, update } = settleOne({
      id,
      before: { tiers: [tier] },
      after: { tiers: [moved] },
    });
    expect(pricing?.tiers).toEqual([tier, moved]);
    expect(update.kept.map(({ promptTokensAbove }) => promptTokensAbove)).toEqual([200_000]);
    expect(update.newRates.map(({ promptTokensAbove }) => promptTokensAbove)).toEqual([272_000]);
  });

  it("sorts a new tier below the one the model already had", () => {
    const lower = { ...tier, promptTokensAbove: 128_000 };
    const { pricing } = settleOne({ id, before: { tiers: [tier] }, after: { tiers: [lower] } });
    expect(pricing?.tiers).toEqual([lower, tier]);
  });

  it("names nothing for a changed price, a first price, a new model or a rate not taken", () => {
    const { update } = settleCatalog({
      previous: catalogOf(
        model("openai/gpt-5"),
        model("gemini/lyria-3", UNPRICED),
        model("openai/whisper-1", { ...UNPRICED, inputCostPerSecond: 1e-4 }),
      ),
      generated: catalogOf(
        model("openai/gpt-5", { inputCostPerToken: 1.5e-6 }),
        model("gemini/lyria-3"),
        model("openai/whisper-1"),
        model("qwen/qwen4"),
      ),
      overlay: {},
    });
    expect(update.newRates).toEqual([]);
    expect(renderCatalogUpdateMarkdown(update)).not.toContain("### New rates");
  });
});
