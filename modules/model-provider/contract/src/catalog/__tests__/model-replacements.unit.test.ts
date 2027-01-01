/**
 * @see modules/model-provider/specs/model-save-check.feature
 */
import { describe, expect, it } from "vitest";

import { findModelsIn } from "../../model-save-check.ts";
import { findModelById } from "../model-catalog.ts";
import { findModelReplacements } from "../model-replacements.ts";
import { modelIdsWithShutdownDate, modelShutdownOf } from "../model-shutdowns.ts";
import { providerModelIdOf } from "../provider-catalogue-vendors.ts";

/** Chat models no single chat model replaces: they speak, draw or complete code. */
const WITHOUT_REPLACEMENT = [
  "openai/gpt-audio",
  "openai/gpt-audio-mini",
  "openai/gpt-realtime",
  "openai/gpt-realtime-mini",
  "gemini/gemini-3.1-flash-image-preview",
  "gemini/gemini-3-pro-image-preview",
  "mistralai/devstral-2512",
  "mistralai/codestral-2508",
];

describe("given the chat models with a shutdown date", () => {
  /** @scenario The model to use instead is one still offered */
  it("replaces each with a catalogue model that has no shutdown date", () => {
    const chat = modelIdsWithShutdownDate.filter((id) => findModelById(id)[0]?.mode === "chat");
    const missing = chat.filter((id) => findModelReplacements(id).length === 0);
    const offered = [...new Set(chat.flatMap(findModelReplacements))];

    expect(missing.toSorted()).toEqual(WITHOUT_REPLACEMENT.toSorted());
    expect(offered.length).toBeGreaterThan(8);
    for (const id of offered) {
      expect(findModelById(id)[0]?.mode, id).toBe("chat");
      expect(modelShutdownOf({ modelId: id, today: "9999-01-01" }).isShutDown, id).toBe(false);
    }
  });

  /** @scenario The model to use instead is one still offered */
  it("names it by the id a call takes, for a batch id and a vendor's id alike", () => {
    expect(findModelReplacements("openai/gpt-5:batch")).toEqual(["openai/gpt-6.2-sol"]);
    expect(findModelReplacements("mistral/mistral-large-2512")).toEqual([
      providerModelIdOf("mistralai/mistral-large-4-0"),
    ]);
    expect(findModelReplacements("azure/gpt-5")).toEqual([]);
  });
});

describe("given a saved config", () => {
  /** @scenario The models of an evaluator and an online evaluation are read where they are saved */
  it.each([
    { config: { model: "openai/a" }, models: ["openai/a"] },
    { config: { settings: { model: "openai/a" } }, models: ["openai/a"] },
    {
      config: { model: "openai/a", settings: { model: "openai/b", embeddings_model: "openai/c" } },
      models: ["openai/a", "openai/b", "openai/c"],
    },
    { config: { settings: { model: "", prompt: "openai/a" } }, models: [] },
    { config: { settings: null, model: 3 }, models: [] },
    { config: null, models: [] },
  ])("reads $models from $config", ({ config, models }) => {
    expect(findModelsIn(config)).toEqual(models);
  });
});
