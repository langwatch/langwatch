import {
  MODEL_PINS,
  type LLMModelEntry,
  type LLMModelPricing,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { findUnpricedModels } from "../catalog-price-audit.rules.ts";
import {
  renderCatalogUpdateMarkdown,
  settleCatalog,
  settleUpdatedAt,
  type CatalogUpdate,
} from "../catalog-safe-update.rules.ts";

function model(id: string, pricing: Partial<LLMModelPricing> = {}): LLMModelEntry {
  return {
    id,
    name: id,
    provider: id.split("/")[0]!,
    pricing: { inputCostPerToken: 1e-6, outputCostPerToken: 4e-6, ...pricing },
    contextLength: 0,
    maxCompletionTokens: null,
    supportedParameters: [],
    defaultParameters: null,
    modality: "text->text",
    mode: "chat",
    supportsImageInput: false,
    supportsAudioInput: false,
    supportsImageOutput: false,
    supportsAudioOutput: false,
  };
}

const catalogOf = (...entries: LLMModelEntry[]): Record<string, LLMModelEntry> =>
  Object.fromEntries(entries.map((entry) => [entry.id, entry]));

const UNPRICED = { inputCostPerToken: 0, outputCostPerToken: 0 };

/** Settles one model whose pricing changed from `before` to `after`. */
function settleOne({
  id,
  before,
  after,
}: {
  id: string;
  before: Partial<LLMModelPricing>;
  after: Partial<LLMModelPricing>;
}) {
  const { models, update } = settleCatalog({
    previous: catalogOf(model(id, before)),
    generated: catalogOf(model(id, after)),
    overlay: {},
  });
  return { pricing: models[id]?.pricing, update };
}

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

  /** @scenario "Keeping an old price never prices a model in two units" */
  it("keeps the old pricing whole when the source moves to another unit", () => {
    const before = { ...UNPRICED, inputCostPerSecond: 1e-4 };
    const { pricing, update } = settleOne({
      id: "openai/whisper-1",
      before,
      after: { inputCostPerToken: 2.5e-6 },
    });

    expect(pricing).toEqual(before);
    expect(update.kept.map(({ field }) => field)).toEqual(["inputCostPerSecond"]);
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

describe("settleCatalog, the written file", () => {
  /** @scenario "The order of models and keys stays and new models go last" */
  it("keeps the place of every known model and key", () => {
    const previous = catalogOf(model("z-ai/glm-5", { inputCacheReadPerToken: 1e-7 }), {
      ...model("openai/gpt-5"),
      defaultParameters: { top_p: 1, temperature: 1 },
    });
    const { id, name, pricing, ...rest } = model("z-ai/glm-5");
    const generated = {
      "qwen/qwen4": model("qwen/qwen4"),
      "openai/gpt-5": {
        ...model("openai/gpt-5"),
        defaultParameters: { temperature: 0.5, seed: 1, top_p: 1 },
      },
      "deepseek/deepseek-v5": model("deepseek/deepseek-v5"),
      "z-ai/glm-5": {
        ...rest,
        description: "new",
        pricing: { inputCacheReadPerToken: 1e-7, ...pricing },
        name,
        id,
      },
    };

    const { models } = settleCatalog({ previous, generated, overlay: {} });

    expect(Object.keys(models)).toEqual([
      "z-ai/glm-5",
      "openai/gpt-5",
      "deepseek/deepseek-v5",
      "qwen/qwen4",
    ]);
    expect(Object.keys(models["z-ai/glm-5"]!)).toEqual([
      ...Object.keys(previous["z-ai/glm-5"]!),
      "description",
    ]);
    expect(Object.keys(models["z-ai/glm-5"]!.pricing)).toEqual(
      Object.keys(previous["z-ai/glm-5"]!.pricing),
    );
    expect(Object.keys(models["openai/gpt-5"]!.defaultParameters!)).toEqual([
      "top_p",
      "temperature",
      "seed",
    ]);
  });

  /** @scenario "The same input twice gives the same file" */
  it("writes the same bytes when the second run finds nothing new", () => {
    const generated = catalogOf(
      model("openai/gpt-5", { inputCostPerToken: 9e-6 }),
      model("qwen/qwen4"),
      model("gemini/lyria-4", UNPRICED),
      model("deepseek/deepseek-v5"),
    );
    const run = ({
      previous,
      now,
    }: {
      previous: { updatedAt?: string; models: Record<string, LLMModelEntry> };
      now: string;
    }) => {
      const { models } = settleCatalog({ previous: previous.models, generated, overlay: {} });
      return { updatedAt: settleUpdatedAt({ previous, models, now }), models };
    };

    const first = run({
      previous: { updatedAt: "2026-12-14", models: catalogOf(model("openai/gpt-5")) },
      now: "2026-12-21",
    });
    const second = run({ previous: first, now: "2026-12-28" });

    expect(first.updatedAt).toBe("2026-12-21");
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("leaves a catalog where every model has a price, whatever the source zeroes", () => {
    const { models } = settleCatalog({
      previous: catalogOf(model("openai/gpt-5")),
      generated: catalogOf(model("openai/gpt-5", UNPRICED), model("gemini/lyria-4", UNPRICED)),
      overlay: {},
    });
    expect(findUnpricedModels(models)).toEqual([]);
  });
});

describe("settleCatalog, the models `latest` is pinned to", () => {
  const pins = Object.values(MODEL_PINS).flatMap(({ main, fast }) => [main, fast]);
  const pinned = catalogOf(...pins.map((id) => model(id)));

  /** @scenario "The report names a pinned model that is missing or behind a newer one" */
  it("names a missing pin and a pin behind a newer model, and writes the same catalog", () => {
    const missing = MODEL_PINS.gemini!.main;
    const behind = MODEL_PINS.anthropic!.main;
    const newer = "anthropic/claude-opus-99";
    const { [missing]: _missing, ...previous } = pinned;
    const generated = { ...previous, [newer]: model(newer) };
    const { models, update } = settleCatalog({ previous, generated, overlay: {} });

    expect(models).toEqual(generated);
    expect(update.outdatedPins).toEqual([
      { provider: "anthropic", variant: "main", pinned: behind, status: "behind", newest: newer },
      { provider: "gemini", variant: "main", pinned: missing, status: "missing" },
    ]);
  });

  /** @scenario "A newer model that is left out does not make a pin outdated" */
  it("compares with the settled catalog, not with what the source lists", () => {
    const newer = "openai/gpt-99-terra";
    const { update } = settleCatalog({
      previous: pinned,
      generated: { ...pinned, [newer]: model(newer, UNPRICED) },
      overlay: {},
    });

    expect(update.leftOut.map(({ modelId }) => modelId)).toEqual([newer]);
    expect(update.outdatedPins).toEqual([]);
  });

  it("finds a pin that only the overlay has", () => {
    const id = MODEL_PINS.openai!.main;
    const { [id]: entry, ...previous } = pinned;
    const { update } = settleCatalog({
      previous,
      generated: previous,
      overlay: { [id]: entry! },
    });

    expect(update.outdatedPins).toEqual([]);
  });

  /** @scenario "The report has no pin section when every pin is up to date" */
  it("reports nothing about pins when each one is the newest of its tier", () => {
    const { update } = settleCatalog({ previous: pinned, generated: pinned, overlay: {} });

    expect(update.outdatedPins).toEqual([]);
    expect(renderCatalogUpdateMarkdown(update)).not.toMatch(/pin/i);
  });
});

describe("renderCatalogUpdateMarkdown", () => {
  const empty: CatalogUpdate = {
    added: [],
    removed: [],
    leftOut: [],
    nowPriced: [],
    newRates: [],
    kept: [],
    held: [],
    moved: [],
    outdatedPins: [],
  };

  /** @scenario "The report lists each kind of change once" */
  it("counts everything and gives each kind one section", () => {
    const markdown = renderCatalogUpdateMarkdown({
      added: ["qwen/qwen4", "qwen/qwen5"],
      removed: [
        { modelId: "mistralai/devstral-2512", isInOverlay: true },
        { modelId: "doubleword/old", isInOverlay: false },
      ],
      leftOut: [
        { modelId: "gemini/lyria-4", pricedAs: undefined },
        { modelId: "gemini/gemini-4-song", pricedAs: "gemini/gemini-4" },
      ],
      nowPriced: ["gemini/lyria-3-pro-preview"],
      newRates: [
        { modelId: "openai/gpt-5", field: "audioCostPerToken", rate: 3.2e-5 },
        {
          modelId: "openai/gpt-5",
          field: "outputCostPerToken",
          promptTokensAbove: 200_000,
          rate: 1.5e-5,
        },
      ],
      kept: [
        {
          modelId: "openai/gpt-5",
          field: "webSearchCostPerQuery",
          previous: 0.01,
          upstream: undefined,
        },
        {
          modelId: "openai/gpt-5",
          field: "inputCacheWrite1hPerToken",
          promptTokensAbove: 200_000,
          previous: 1.2e-5,
          upstream: undefined,
        },
        {
          modelId: "z-ai/glm-5",
          field: "inputCacheReadPerToken",
          previous: 5e-7,
          upstream: undefined,
          aboveInputPrice: 3e-7,
        },
      ],
      held: [
        { modelId: "openai/gpt-7", field: "inputCostPerToken", previous: 1e-6, upstream: 3e-6 },
      ],
      moved: [
        { modelId: "z-ai/glm-5", field: "outputCostPerToken", previous: 5e-7, upstream: 1.84e-7 },
      ],
      outdatedPins: [],
    });

    expect(markdown).toBe(`## Catalog update

Added 2, removed 2, left out 2. Models with a price kept: 2, held: 1, moved a lot: 1. Token prices are per million tokens.

### Left out: new, but no usable price (2)

- \`gemini/lyria-4\`: until it has a price, its calls have no cost
- \`gemini/gemini-4-song\`: until it has a price, its calls are priced as \`gemini/gemini-4\`

### Now has a price (1)

If one of these is on a list of known unpriced models, its line there can go.

- \`gemini/lyria-3-pro-preview\`

### New rates on models that already had a price (1)

- \`openai/gpt-5\`: audio $32, output above 200000 tokens $15

### Kept: the source stopped sending this price (2)

- \`openai/gpt-5\`: web search $0.01 per query, input cache write 1h above 200000 tokens $12
- \`z-ai/glm-5\`: input cache read $0.5

### Odd: a kept cache read price above the input price (1)

The old price stays. Check the vendor's price page and correct it in \`model-catalog.json\`.

- \`z-ai/glm-5\`: input cache read $0.5 is above input $0.3

### Held at the old price: more than doubled or halved (1)

If the vendor's price page confirms a move, set the new price in \`model-catalog.json\`.

- \`openai/gpt-7\`: input $1 → $3

### Big moves that went through (1)

- \`z-ai/glm-5\`: output $0.5 → $0.184

### Removed (2)

- \`mistralai/devstral-2512\`: the overlay still prices it
- \`doubleword/old\``);
  });

  it("leaves out the sections with nothing in them", () => {
    expect(renderCatalogUpdateMarkdown(empty)).not.toContain("###");
  });

  /** @scenario "The report names a pinned model that is missing or behind a newer one" */
  it("lists each outdated pin and says a person must move it", () => {
    const markdown = renderCatalogUpdateMarkdown({
      ...empty,
      outdatedPins: [
        {
          provider: "anthropic",
          variant: "main",
          pinned: "anthropic/claude-opus-5-5",
          status: "behind",
          newest: "anthropic/claude-opus-5-6",
        },
        {
          provider: "gemini",
          variant: "fast",
          pinned: "gemini/gemini-3.5-flash-lite",
          status: "missing",
        },
      ],
    });

    expect(markdown).toContain(`### Outdated pins: a person must move these (2)

The sync never moves a pin. Some wait on purpose: read the comment on \`MODEL_PINS\` in \`model-tiers.ts\` before you change one there.

- \`anthropic/claude-opus-5-5\` (anthropic main): \`anthropic/claude-opus-5-6\` is newer
- \`gemini/gemini-3.5-flash-lite\` (gemini fast): missing from the catalog`);
  });

  /** @scenario "A very long list in the report is cut" */
  it("cuts a long section and says how many more there are", () => {
    const kept = Array.from({ length: 45 }, (_, index) => ({
      modelId: `openai/model-${index}`,
      field: "webSearchCostPerQuery",
      previous: 0.01,
      upstream: undefined,
    }));
    const markdown = renderCatalogUpdateMarkdown({ ...empty, kept });

    expect(markdown).toContain("(45)");
    expect(markdown).toContain("openai/model-39`");
    expect(markdown).not.toContain("openai/model-40`");
    expect(markdown).toContain("- and 5 more, listed in the job log");
  });
});
