/**
 * Automatic picks stay on the pins, against the committed catalog and one with newer releases.
 * @see specs/model-providers/latest-alias-resolution.feature
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { allModelOptions } from "../../model-options.ts";
import {
  allLatestAliases,
  findAliasTarget,
  findOutdatedModelPins,
  pickRecommendedChatModel,
} from "../latest-aliases.ts";
import {
  findModelById,
  getModelsForProvider,
  getPickableProviderModelOptions,
  llmModels,
} from "../model-catalog.ts";
import { MODEL_PINS, pickNewestChatModel, TIERED_PROVIDERS } from "../model-tiers.ts";
import { findRecommendedChatModels } from "../recommended-chat-models.ts";
import { MODEL_TIERS, suggestTierTargets } from "../tier-targets.ts";

const OPUS_5_5 = "anthropic/claude-opus-5-5";
const SONNET_5_5 = "anthropic/claude-sonnet-5-5";
const OPUS_5_6 = "anthropic/claude-opus-5-6";
const SONNET_5_6 = "anthropic/claude-sonnet-5-6";

const chatIdsOf = (provider: string): string[] =>
  getModelsForProvider(provider)
    .filter((model) => model.mode === "chat")
    .map((model) => model.id);

describe("given the committed catalog carries Claude 5.6", () => {
  describe("when a model is picked automatically", () => {
    /** @scenario Automatic picks stay on Claude 5.5 while the catalog carries Claude 5.6 */
    it("stays on Opus 5.5 and Sonnet 5.5", () => {
      const suggested = (tier: "complex" | "reasoning" | "fast") =>
        suggestTierTargets({ tier, boundProviderTypes: ["anthropic"] })[0]?.modelId;

      expect(chatIdsOf("anthropic")).toEqual(expect.arrayContaining([OPUS_5_6, SONNET_5_6]));
      expect(findAliasTarget("anthropic/latest")).toEqual([OPUS_5_5]);
      expect(findAliasTarget("anthropic/latest-mini")).toEqual([SONNET_5_5]);
      expect(pickRecommendedChatModel("anthropic")).toBe(OPUS_5_5);
      expect(findRecommendedChatModels({ provider: "anthropic", limit: 1 })).toEqual([
        "claude-opus-5-5",
      ]);
      expect(suggested("complex")).toBe(OPUS_5_5);
      expect(suggested("reasoning")).toBe(OPUS_5_5);
      expect(suggested("fast")).toBe(SONNET_5_5);
      expect(pickNewestChatModel({ models: chatIdsOf("anthropic") })).toBe(OPUS_5_5);
    });
  });

  describe("when a reader opens the model picker", () => {
    /** @scenario A release newer than the pin can still be picked by name */
    it.each([OPUS_5_6, SONNET_5_6])("offers %s", (id) => {
      const listed = getPickableProviderModelOptions("anthropic", "chat").map(({ value }) => value);

      expect(listed).toContain(id.slice("anthropic/".length));
      expect(allModelOptions).toContain(id);
    });
  });

  describe("when an account offers Claude 5.6 without the pinned Opus 5.5", () => {
    /** @scenario The fallback model does not go past a pin the account does not offer */
    it.each([
      { offered: [OPUS_5_6, "anthropic/claude-opus-5"], picked: "anthropic/claude-opus-5" },
      { offered: [OPUS_5_6, SONNET_5_6, SONNET_5_5], picked: SONNET_5_5 },
      { offered: [`${OPUS_5_6}-20261221`, SONNET_5_5], picked: SONNET_5_5 },
    ])("falls back to $picked", ({ offered, picked }) => {
      expect(pickNewestChatModel({ models: offered })).toBe(picked);
    });

    /** @scenario Claude on Bedrock is not held to the Anthropic pin */
    it("leaves a Bedrock list on its newest model", () => {
      const opus = (minor: number) => `bedrock/us.anthropic.claude-opus-5-${minor}-v1:0`;

      expect(pickNewestChatModel({ models: [opus(5), opus(6)] })).toBe(opus(6));
    });
  });
});

/** Made-up releases, newer than anything each provider ships: [main tier, fast tier]. */
const NEWER_FLAGSHIPS: Record<string, readonly [string, string]> = {
  openai: ["openai/gpt-99-terra", "openai/gpt-99-luna"],
  anthropic: ["anthropic/claude-opus-99", "anthropic/claude-sonnet-99"],
  gemini: ["gemini/gemini-99-flash", "gemini/gemini-99-flash-lite"],
  deepseek: ["deepseek/deepseek-v99-pro", "deepseek/deepseek-v99-flash"],
};

const automaticPicks = () => ({
  aliases: allLatestAliases(),
  suggested: MODEL_TIERS.map((tier) => suggestTierTargets({ tier, limit: 3 })),
  byProvider: TIERED_PROVIDERS.map((provider) => ({
    recommended: pickRecommendedChatModel(provider),
    firstPill: findRecommendedChatModels({ provider, limit: 1 }),
    fallback: pickNewestChatModel({ models: chatIdsOf(provider) }),
  })),
});

describe("given a catalog sync that brings a newer flagship for every pinned provider", () => {
  const before = automaticPicks();
  const added = Object.values(NEWER_FLAGSHIPS).flat();

  beforeEach(() => {
    for (const [provider, ids] of Object.entries(NEWER_FLAGSHIPS)) {
      const pinned = findModelById(MODEL_PINS[provider]!.main)[0]!;
      for (const id of ids) llmModels.models[id] = { ...pinned, id };
    }
  });

  afterEach(() => {
    for (const id of added) delete llmModels.models[id];
  });

  describe("when a model is picked automatically", () => {
    /** @scenario A newer flagship in the catalog moves no automatic pick */
    it("picks what it picked before the sync", () => {
      expect(Object.keys(NEWER_FLAGSHIPS).toSorted()).toEqual(TIERED_PROVIDERS.toSorted());
      expect(TIERED_PROVIDERS.flatMap(chatIdsOf)).toEqual(expect.arrayContaining(added));
      expect(automaticPicks()).toEqual(before);
    });
  });

  describe("when the outdated pins are listed", () => {
    /** @scenario A pin behind the newest release is reported */
    it("names each pin and the newer model, and leaves out a pin that is newest", () => {
      const rankedPins = Object.entries(MODEL_PINS).filter(([provider]) =>
        TIERED_PROVIDERS.includes(provider),
      );
      expect(findOutdatedModelPins()).toEqual(
        rankedPins.flatMap(([provider, { main, fast }]) => [
          {
            provider,
            variant: "main",
            pinned: main,
            status: "behind",
            newest: NEWER_FLAGSHIPS[provider]![0],
          },
          {
            provider,
            variant: "fast",
            pinned: fast,
            status: "behind",
            newest: NEWER_FLAGSHIPS[provider]![1],
          },
        ]),
      );
      const pinnedOnly = Object.fromEntries(
        Object.values(MODEL_PINS)
          .flatMap(({ main, fast }) => [main, fast])
          .map((id) => [id, llmModels.models[id]!]),
      );
      expect(findOutdatedModelPins({ models: pinnedOnly })).toEqual([]);
    });
  });
});

describe("given a catalog that no longer carries the pinned Opus 5.5", () => {
  const { [OPUS_5_5]: _removed, ...withoutPin } = llmModels.models;
  const withoutAnyOpus = Object.fromEntries(
    Object.entries(withoutPin).filter(([id]) => !id.startsWith("anthropic/claude-opus-")),
  );
  const withOnlyOlderOpus = {
    ...withoutAnyOpus,
    "anthropic/claude-opus-5": llmModels.models["anthropic/claude-opus-5"]!,
  };

  describe("when the outdated pins are listed", () => {
    /** @scenario A pin the catalog no longer carries is reported as missing */
    it.each([
      { left: "newer and older Opus models", models: withoutPin },
      { left: "only an older Opus", models: withOnlyOlderOpus },
      { left: "no Opus at all", models: withoutAnyOpus },
    ])("reports the pin as missing with $left, and names no newest model", ({ models }) => {
      const mainPin = findOutdatedModelPins({ models }).filter(
        ({ provider, variant }) => provider === "anthropic" && variant === "main",
      );

      expect(mainPin).toEqual([
        { provider: "anthropic", variant: "main", pinned: OPUS_5_5, status: "missing" },
      ]);
    });
  });
});
