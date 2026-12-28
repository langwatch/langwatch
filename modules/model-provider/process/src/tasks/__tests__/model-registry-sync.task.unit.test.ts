import fs from "node:fs";

import type { LLMModelEntry, LLMModelPricing } from "@langwatch/model-provider-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { catalogOf, model, UNPRICED } from "../../rules/__tests__/catalog-safe-update.fixture.ts";
import {
  ModelRegistrySyncTask,
  settleRegistry,
  syncModelRegistry,
} from "../model-registry-sync.task.ts";

vi.mock("@openrouter/sdk", () => ({
  OpenRouter: class {
    models = {
      list: async () => ({
        data: [{ id: "qwen/qwen4", name: "Qwen 4", pricing: { prompt: "0.000001" } }],
      }),
    };
  },
}));

describe("ModelRegistrySyncTask", () => {
  it("is named model-registry-sync", () => {
    const task = ModelRegistrySyncTask.create({ apiKey: () => "sk-or-test" });
    expect(task.name).toBe("model-registry-sync");
  });

  describe("when no OpenRouter API key is configured", () => {
    it("refuses to run", async () => {
      const task = ModelRegistrySyncTask.create({ apiKey: () => undefined });
      const controller = new AbortController();

      await expect(task.run({ args: [], signal: controller.signal })).rejects.toThrow(
        "OPENROUTER_API_KEY environment variable is not set",
      );
    });
  });
});

function settle({
  previous,
  generated,
  litellmById,
}: {
  previous: Record<string, LLMModelEntry>;
  generated: Record<string, LLMModelEntry>;
  litellmById?: Record<string, LLMModelPricing>;
}) {
  return settleRegistry({
    previous: { updatedAt: "2026-12-14", models: previous },
    generated,
    overlay: {},
    litellmById,
    unrepresentable: [],
    baseline: {},
    now: "2026-12-21",
  });
}

describe("settleRegistry", () => {
  describe("given a source that zeroes a known price and lists a new model without one", () => {
    const previous = catalogOf(model("openai/gpt-7"));
    const generated = catalogOf(model("openai/gpt-7", UNPRICED), model("gemini/lyria-4", UNPRICED));

    /** @scenario "The settled catalogue is the one that is audited and written" */
    it("writes and audits the kept price, and leaves out the model without one", () => {
      const twice = { inputCostPerToken: 2e-6, outputCostPerToken: 4e-6 };
      const { registry, report, reportMarkdown } = settle({
        previous,
        generated,
        litellmById: { "openai/gpt-7": twice },
      });

      expect(registry).toEqual({ updatedAt: "2026-12-14", modelCount: 1, models: previous });
      // An audit of the unsettled models would list both as unpriced and compare neither.
      expect(report.unpriced).toEqual([]);
      expect(report.crossSource).toMatchObject([
        { modelId: "openai/gpt-7", field: "inputCostPerToken", catalog: 1e-6, upstream: 2e-6 },
      ]);
      expect(reportMarkdown).toMatch(/^## Catalog update\n[^]*\n## Price registry audit\n/);
      expect(reportMarkdown).toContain("- `gemini/lyria-4`: until it has a price");
    });

    it("takes the new time when a model was added", () => {
      const { registry } = settle({
        previous,
        generated: { ...generated, ...catalogOf(model("qwen/qwen4")) },
      });
      expect(registry).toMatchObject({ updatedAt: "2026-12-21", modelCount: 2 });
    });
  });

  describe("given a source that moves a model to another billing unit", () => {
    /** @scenario "A changed billing unit always stops the weekly update" */
    it("asks for a decision although litellm was not read", () => {
      const id = "elevenlabs/scribe_v2";
      const { registry, blocking, reportMarkdown } = settle({
        previous: catalogOf(model(id, { ...UNPRICED, inputCostPerSecond: 1e-4 })),
        generated: catalogOf(model(id)),
      });

      expect(registry.models[id]?.pricing).toEqual({ ...UNPRICED, inputCostPerSecond: 1e-4 });
      expect(blocking).toHaveLength(1);
      expect(reportMarkdown).toContain("need a decision before this merges");
      expect(reportMarkdown).toContain("### Billing unit changed");
      expect(reportMarkdown).not.toContain("### Kept");
    });
  });

  describe("given a model whose rates litellm decides, with a long prompt tier on disk", () => {
    const id = "xai/grok-4.7";
    const tiers = [{ promptTokensAbove: 200_000, inputCostPerToken: 4e-6 }];
    const run = { previous: catalogOf(model(id, { tiers })), generated: catalogOf(model(id)) };

    /** @scenario "A long prompt tier litellm removed does not come back" */
    it("drops the tier when litellm prices the model without it", () => {
      const { registry, reportMarkdown } = settle({
        ...run,
        litellmById: { [id]: model(id).pricing },
      });
      expect(registry.models[id]?.pricing.tiers).toBeUndefined();
      expect(reportMarkdown).toContain("### Long prompt prices taken away");
    });

    /** @scenario "A long prompt tier stays when litellm could not be read" */
    it.each([
      ["could not be read", undefined],
      ["does not price the model", {}],
    ])("keeps the tier when litellm %s", (_reason, litellmById) => {
      const { registry, update } = settle({ ...run, litellmById });
      expect(registry.models[id]?.pricing.tiers).toEqual(tiers);
      expect(update.kept).toHaveLength(1);
    });
  });
});

describe("syncModelRegistry", () => {
  const written: string[] = [];
  let failingFile: string | undefined;

  beforeEach(() => {
    written.length = 0;
    failingFile = undefined;
    vi.stubGlobal("fetch", async () => Response.json({ data: [] }));
    vi.spyOn(fs, "writeFileSync").mockImplementation((path) => {
      const file = String(path).split("/").at(-1)!;
      if (file === failingFile) throw new Error("disk full");
      written.push(file);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const sync = () =>
    syncModelRegistry({
      apiKey: "sk-or-test",
      doublewordApiKey: undefined,
      litellm: {
        fetchPriceRegistry: async () => ({
          outcome: "unavailable",
          reason: "transport_failed",
          detail: "offline",
        }),
      },
      doubleword: { fetchModels: () => Promise.reject(new Error("no key, so never called")) },
    });

  it("writes the report, then the catalog", async () => {
    await sync();
    expect(written).toEqual(["model-registry-audit.md", "model-catalog.json"]);
  });

  /** @scenario "A report that cannot be written stops the run before the catalogue is written" */
  it("fails without writing the catalog when the report cannot be written", async () => {
    failingFile = "model-registry-audit.md";
    await expect(sync()).rejects.toThrow("disk full");
    expect(written).toEqual([]);
  });
});
