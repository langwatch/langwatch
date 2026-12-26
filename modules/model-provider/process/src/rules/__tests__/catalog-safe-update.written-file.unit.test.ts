import { MODEL_PINS, type LLMModelEntry } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { findUnpricedModels } from "../catalog-price-audit.rules.ts";
import { settleCatalog, settleUpdatedAt } from "../catalog-safe-update.rules.ts";
import { renderCatalogUpdateMarkdown } from "../catalog-update-report.rules.ts";
import { catalogOf, model, UNPRICED } from "./catalog-safe-update.fixture.ts";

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
