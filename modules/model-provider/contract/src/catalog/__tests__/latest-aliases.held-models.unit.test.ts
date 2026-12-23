/**
 * Claude 5.6 is held from automatic picks, against the committed catalog and a refreshed one.
 * @see specs/model-providers/latest-alias-resolution.feature
 */
import { afterEach, describe, expect, it } from "vitest";

import { allModelOptions } from "../../model-options.ts";
import { findAliasTarget, pickRecommendedChatModel } from "../latest-aliases.ts";
import { findModelById, getPickableProviderModelOptions, llmModels } from "../model-catalog.ts";
import { pickNewestChatModel } from "../model-tiers.ts";
import { findRecommendedChatModels } from "../recommended-chat-models.ts";
import { suggestTierTargets } from "../tier-targets.ts";

const OPUS_5_5 = "anthropic/claude-opus-5-5";
const SONNET_5_5 = "anthropic/claude-sonnet-5-5";
const HELD = ["anthropic/claude-opus-5-6", "anthropic/claude-sonnet-5-6"];

const anthropicChatIds = (): string[] =>
  Object.values(llmModels.models)
    .filter((model) => model.provider === "anthropic" && model.mode === "chat")
    .map((model) => model.id);

describe("given the committed catalog carries Claude 5.6", () => {
  describe("when a model is picked automatically", () => {
    /** @scenario Automatic picks stay on Claude 5.5 while Claude 5.6 is held */
    it("stays on Opus 5.5 and Sonnet 5.5", () => {
      const suggested = (tier: "complex" | "reasoning" | "fast") =>
        suggestTierTargets({ tier, boundProviderTypes: ["anthropic"] })[0]?.modelId;

      expect(anthropicChatIds()).toEqual(expect.arrayContaining(HELD));
      expect(findAliasTarget("anthropic/latest")).toEqual([OPUS_5_5]);
      expect(findAliasTarget("anthropic/latest-mini")).toEqual([SONNET_5_5]);
      expect(pickRecommendedChatModel("anthropic")).toBe(OPUS_5_5);
      expect(findRecommendedChatModels({ provider: "anthropic", limit: 1 })).toEqual([
        "claude-opus-5-5",
      ]);
      expect(suggested("complex")).toBe(OPUS_5_5);
      expect(suggested("reasoning")).toBe(OPUS_5_5);
      expect(suggested("fast")).toBe(SONNET_5_5);
      expect(pickNewestChatModel({ models: anthropicChatIds() })).toBe(OPUS_5_5);
    });
  });

  describe("when a reader opens the model picker", () => {
    /** @scenario A held release can still be picked by name */
    it.each(HELD)("offers %s", (id) => {
      const listed = getPickableProviderModelOptions("anthropic", "chat").map(({ value }) => value);

      expect(listed).toContain(id.slice("anthropic/".length));
      expect(allModelOptions).toContain(id);
    });
  });
});

describe("given a refreshed catalog that lists Claude 5.6 again", () => {
  const added: string[] = [];

  afterEach(() => {
    for (const id of added.splice(0)) delete llmModels.models[id];
  });

  describe("when a model is picked automatically", () => {
    /** @scenario A catalog sync does not undo the hold */
    it("stays on 5.5, whichever 5.6 variants the sync brings", () => {
      for (const held of HELD) {
        const entry = findModelById(held)[0]!;
        llmModels.models[held] = { ...entry };
        for (const suffix of ["-20261221", "-fast", "-fast:batch"]) {
          const id = `${held}${suffix}`;
          llmModels.models[id] = { ...entry, id };
          added.push(id);
        }
      }

      expect(anthropicChatIds()).toEqual(expect.arrayContaining(added));
      expect(findAliasTarget("anthropic/latest")).toEqual([OPUS_5_5]);
      expect(findAliasTarget("anthropic/latest-mini")).toEqual([SONNET_5_5]);
      expect(pickNewestChatModel({ models: anthropicChatIds() })).toBe(OPUS_5_5);
    });
  });
});
