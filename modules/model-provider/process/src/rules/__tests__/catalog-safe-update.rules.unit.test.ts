import { describe, expect, it } from "vitest";

import { renderCatalogUpdateMarkdown } from "../catalog-update-report.rules.ts";
import { model, settleOne, UNPRICED } from "./catalog-safe-update.fixture.ts";

describe("settleCatalog, a price the source stops sending", () => {
  /** @scenario "A price a source stops sending keeps its old value" */
  it.each(["openai/gpt-7", "gemini/gemma-3-27b-it", "gryphe/mythomax-l2-13b"])(
    "keeps the missing and the zeroed prices of %s",
    (id) => {
      const { pricing, update } = settleOne({
        id,
        before: { inputCostPerToken: 1e-6, webSearchCostPerQuery: 0.01 },
        after: { inputCostPerToken: 0 },
      });

      expect(pricing).toMatchObject({ inputCostPerToken: 1e-6, webSearchCostPerQuery: 0.01 });
      expect(update.kept).toEqual([
        { modelId: id, field: "inputCostPerToken", previous: 1e-6, upstream: 0 },
        { modelId: id, field: "webSearchCostPerQuery", previous: 0.01, upstream: undefined },
      ]);
      expect(update.moved).toEqual([]);
    },
  );

  /** @scenario "A model past its shutdown date keeps its prices" */
  it("keeps the prices of a model its provider shut down", () => {
    const before = { webSearchCostPerQuery: 0.01 };
    const { pricing } = settleOne({ id: "openai/gpt-3.5-turbo-0613", before, after: UNPRICED });

    expect(pricing).toEqual(model("openai/gpt-3.5-turbo-0613", before).pricing);
  });

  it("does not let a router marker replace a price", () => {
    const { pricing, update } = settleOne({
      id: "qwen/qwen4",
      before: {},
      after: { inputCostPerToken: -1, outputCostPerToken: -1 },
    });
    expect(pricing).toEqual(model("qwen/qwen4").pricing);
    expect(update.kept).toHaveLength(2);
  });

  /** @scenario "A long prompt rate a source stops sending is kept" */
  it("keeps a dropped tier, and a rate dropped from a tier that stays", () => {
    const low = { promptTokensAbove: 200_000, inputCostPerToken: 2e-6, outputCostPerToken: 6e-6 };
    const high = { promptTokensAbove: 500_000, inputCostPerToken: 3e-6 };
    const { pricing, update } = settleOne({
      id: "anthropic/claude-sonnet-4-5",
      before: { tiers: [low, high] },
      after: { tiers: [{ promptTokensAbove: 200_000, inputCostPerToken: 2.5e-6 }] },
    });

    expect(pricing?.tiers).toEqual([{ ...low, inputCostPerToken: 2.5e-6 }, high]);
    expect(update.kept.map(({ field, promptTokensAbove }) => [promptTokensAbove, field])).toEqual([
      [200_000, "outputCostPerToken"],
      [500_000, "inputCostPerToken"],
    ]);
  });
});

describe("settleCatalog, a source that moves to another billing unit", () => {
  const id = "openai/whisper-1";
  const perSecond = { ...UNPRICED, inputCostPerSecond: 1e-4 };

  /** @scenario "Keeping an old price never prices a model in two units" */
  it("keeps the old pricing whole and names the change once, with both prices", () => {
    const { pricing, update } = settleOne({
      id,
      before: { ...perSecond, webSearchCostPerQuery: 0.01 },
      after: { inputCostPerToken: 2.5e-6, webSearchCostPerQuery: 0.05 },
    });

    const before = { ...perSecond, webSearchCostPerQuery: 0.01 };
    expect(pricing).toEqual(before);
    expect(update.unitChanges).toEqual([
      {
        modelId: id,
        previous: before,
        upstream: {
          inputCostPerToken: 2.5e-6,
          outputCostPerToken: 4e-6,
          webSearchCostPerQuery: 0.05,
        },
      },
    ]);
    expect(update).toMatchObject({ kept: [], held: [], moved: [], newRates: [] });
  });

  it("names the change again on every run until a person takes the new price", () => {
    const { pricing } = settleOne({ id, before: perSecond, after: {} });
    const again = settleOne({ id, before: pricing!, after: {} });
    const taken = settleOne({ id, before: {}, after: {} });

    expect(again.update.unitChanges).toHaveLength(1);
    expect(taken.update.unitChanges).toEqual([]);
  });

  it("is no unit change when the source only stops sending the price", () => {
    const { update } = settleOne({ id, before: perSecond, after: UNPRICED });
    expect(update.unitChanges).toEqual([]);
    expect(update.kept).toHaveLength(1);
  });
});

describe("settleCatalog, a long prompt tier litellm decides", () => {
  const id = "xai/grok-4.7";
  const low = { promptTokensAbove: 200_000, inputCostPerToken: 2e-6 };
  const high = { promptTokensAbove: 500_000, inputCostPerToken: 3e-6 };

  /** @scenario "A long prompt tier litellm removed does not come back" */
  it("drops a tier litellm no longer has and names it, and keeps the others", () => {
    const { pricing, update } = settleOne({
      id,
      before: { tiers: [low, high] },
      after: { tiers: [low] },
      isTierSetFromLitellm: true,
    });

    expect(pricing?.tiers).toEqual([low]);
    expect(update.droppedTierRates).toEqual([
      { modelId: id, field: "inputCostPerToken", promptTokensAbove: 500_000, rate: 3e-6 },
    ]);
    expect(update.kept).toEqual([]);
  });

  it("leaves no tiers when litellm has none, and still keeps a lost base price", () => {
    const { pricing, update } = settleOne({
      id,
      before: { tiers: [low], webSearchCostPerQuery: 0.01 },
      after: {},
      isTierSetFromLitellm: true,
    });

    expect(pricing).toEqual({ ...model(id).pricing, webSearchCostPerQuery: 0.01 });
    expect(update.kept.map(({ field }) => field)).toEqual(["webSearchCostPerQuery"]);
  });
});

describe("settleCatalog, a kept cache read price", () => {
  const id = "deepseek/deepseek-v5";

  /** @scenario "A kept cache read price above the new input price is kept and named as odd" */
  it("keeps it and names it as odd when the input price drops below it", () => {
    const { pricing, update } = settleOne({
      id,
      before: { inputCostPerToken: 1e-6, inputCacheReadPerToken: 5e-7 },
      after: { inputCostPerToken: 3e-7 },
    });

    expect(pricing).toMatchObject({ inputCostPerToken: 3e-7, inputCacheReadPerToken: 5e-7 });
    expect(update.kept).toEqual([
      {
        modelId: id,
        field: "inputCacheReadPerToken",
        previous: 5e-7,
        upstream: undefined,
        aboveInputPrice: 3e-7,
      },
    ]);
    const odd = renderCatalogUpdateMarkdown(update).split("### Odd: ")[1];
    expect(odd).toContain(`- \`${id}\`: input cache read $0.5 is above input $0.3`);
  });

  it("compares a long prompt rate with the input price of the same tier", () => {
    const tier = { promptTokensAbove: 200_000, inputCostPerToken: 2e-6 };
    const { update } = settleOne({
      id,
      before: { tiers: [{ ...tier, inputCacheReadPerToken: 1.5e-6 }] },
      after: { tiers: [{ ...tier, inputCostPerToken: 1.2e-6 }] },
    });
    expect(update.kept.map((change) => change.aboveInputPrice)).toEqual([1.2e-6]);

    const { update: usual } = settleOne({
      id,
      before: { tiers: [{ ...tier, inputCacheReadPerToken: 1.5e-6 }] },
      after: { tiers: [tier] },
    });
    expect(usual.kept.map((change) => change.aboveInputPrice)).toEqual([undefined]);
  });

  it("is not odd at or below the input price, or when the source still sends it", () => {
    const before = { inputCostPerToken: 1e-6, inputCacheReadPerToken: 5e-7 };
    const equal = settleOne({ id, before, after: { inputCostPerToken: 5e-7 } });
    const sent = settleOne({
      id,
      before,
      after: { inputCostPerToken: 3e-7, inputCacheReadPerToken: 5e-7 },
    });

    expect(equal.update.kept).toHaveLength(1);
    expect(renderCatalogUpdateMarkdown(equal.update)).not.toContain("### Odd");
    expect(renderCatalogUpdateMarkdown(sent.update)).not.toContain("### Odd");
  });
});

describe("settleCatalog, a price that moves a lot", () => {
  /** @scenario "A price that more than doubles or halves at a held provider is held" */
  it.each(["openai/gpt-7", "anthropic/claude-opus-7", "gemini/gemini-5"])(
    "holds both directions at %s and lets smaller moves through",
    (id) => {
      const { pricing, update } = settleOne({
        id,
        before: { inputCostPerToken: 1e-6, outputCostPerToken: 4e-6, inputCacheReadPerToken: 1e-7 },
        after: {
          inputCostPerToken: 2.1e-6,
          outputCostPerToken: 1.9e-6,
          inputCacheReadPerToken: 1.5e-7,
        },
      });

      expect(pricing).toEqual({
        inputCostPerToken: 1e-6,
        outputCostPerToken: 4e-6,
        inputCacheReadPerToken: 1.5e-7,
      });
      expect(update.held).toEqual([
        { modelId: id, field: "inputCostPerToken", previous: 1e-6, upstream: 2.1e-6 },
        { modelId: id, field: "outputCostPerToken", previous: 4e-6, upstream: 1.9e-6 },
      ]);
      expect(update.moved).toEqual([]);
    },
  );

  /** @scenario "A price that exactly doubles or halves goes through" */
  it("lets an exact double and an exact half through", () => {
    const after = { inputCostPerToken: 2e-6, outputCostPerToken: 2e-6 };
    const { pricing, update } = settleOne({ id: "openai/gpt-7", before: {}, after });

    expect(pricing).toEqual(after);
    expect(update.held).toEqual([]);
    expect(update.moved).toEqual([]);
  });

  /** @scenario "A big move on an open weight model goes through" */
  it.each(["openai/gpt-oss-20b", "gemini/gemma-3-27b-it"])("lets %s through", (id) => {
    const { pricing, update } = settleOne({
      id,
      before: { inputCostPerToken: 1.7e-7 },
      after: { inputCostPerToken: 3e-8 },
    });

    expect(pricing?.inputCostPerToken).toBe(3e-8);
    expect(update.held).toEqual([]);
    expect(update.moved).toEqual([
      { modelId: id, field: "inputCostPerToken", previous: 1.7e-7, upstream: 3e-8 },
    ]);
  });

  /** @scenario "A big move at any other provider goes through" */
  it("lets another provider through", () => {
    const { pricing, update } = settleOne({
      id: "deepseek/deepseek-v5",
      before: { inputCostPerToken: 2e-8 },
      after: { inputCostPerToken: 9.8e-8 },
    });

    expect(pricing?.inputCostPerToken).toBe(9.8e-8);
    expect(update.moved).toHaveLength(1);
  });
});
