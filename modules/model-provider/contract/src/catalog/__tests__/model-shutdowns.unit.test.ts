/**
 * @see specs/model-providers/model-picker-callable-ids.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { allModelOptions } from "../../model-options.ts";
import { savedModelLabel } from "../../model-provider-display-names.ts";
import {
  modelSelectionFrom,
  modelShutdownNoticeOf,
  savedModelNoticeOf,
  unavailableModelMark,
  unavailableModelReason,
} from "../../model-selection.ts";
import { allLatestAliases, DEFAULT_MODEL } from "../latest-aliases.ts";
import { findModelById, getPickableProviderModelOptions } from "../model-catalog.ts";
import {
  isShutDownModel,
  modelIdsThatLeftTheCatalogue,
  modelIdsWithShutdownDate,
  modelShutdownOf,
  modelsShutDownWithin,
  upcomingModelShutdownOf,
} from "../model-shutdowns.ts";
import { findRecommendedChatModels } from "../recommended-chat-models.ts";
import { MODEL_TIERS, suggestTierTargets } from "../tier-targets.ts";

const RETIRED = ["openai/gpt-5", "openai/gpt-5-mini", "openai/gpt-5-nano", "openai/o4-mini"];

describe("given a model its provider shut down", () => {
  describe("when the model picker options are built", () => {
    /** @scenario A model its provider shut down is not offered */
    it("leaves it out of every list and keeps its price", () => {
      const listed = getPickableProviderModelOptions("openai", "chat").map(({ value }) => value);
      const recommended = findRecommendedChatModels({ provider: "openai", limit: 500 });

      for (const id of RETIRED) {
        const bare = id.slice("openai/".length);
        expect(allModelOptions, id).not.toContain(id);
        expect(listed, id).not.toContain(bare);
        expect(recommended, id).not.toContain(bare);
        expect(findModelById(id)[0]?.pricing.inputCostPerToken, id).toBeGreaterThan(0);
      }
      expect(listed).toContain("gpt-6-luna");
    });

    /** @scenario A custom model an admin added is offered whatever its shutdown date */
    it("offers it as a custom model an admin added", () => {
      const { selectOptions } = modelSelectionFrom({
        providers: [
          {
            provider: "openai",
            enabled: true,
            customModels: [{ modelId: "gpt-5", displayName: "gpt-5", mode: "chat" }],
          },
        ],
        options: allModelOptions,
        mode: "chat",
        featureKey: undefined,
      });

      expect(selectOptions.map(({ value }) => value)).toContain("openai/gpt-5");
    });
  });

  describe("when aliases, suggestions and the built-in fallback are resolved", () => {
    /** @scenario No alias or built-in fallback resolves to a model that was shut down */
    it("names none of them", () => {
      const resolved = [
        DEFAULT_MODEL,
        ...allLatestAliases().flatMap((alias) => alias.resolved ?? []),
        ...MODEL_TIERS.flatMap((tier) =>
          suggestTierTargets({ tier, limit: 1000 }).map(({ modelId }) => modelId),
        ),
      ];

      expect(resolved.length).toBeGreaterThan(20);
      expect(resolved.filter(isShutDownModel)).toEqual([]);
    });
  });

  describe("when a saved value names it", () => {
    it("says who shut it down, when, and what to do", () => {
      expect(unavailableModelMark({ model: "openai/gpt-5" })).toBe("Model no longer offered");
      expect(unavailableModelReason({ model: "openai/gpt-5" })).toBe(
        "OpenAI shut this model down on 11 December 2026. Pick a different model.",
      );
      const label = (fullModelId: string, offered: string[] = []) =>
        savedModelLabel({ fullModelId, offered });
      expect(label("openai/gpt-5")).toBe("gpt-5 (no longer offered)");
      expect(label("openai/gpt-5", ["openai/gpt-5"])).toBe("gpt-5");
      expect(label("openai/gpt-6-luna")).toBe("gpt-6-luna");
    });
  });
});

describe("given the models Doubleword retired on 21 December 2026", () => {
  const RETIRED_TO_REPLACEMENT = {
    "deepseek-ai/DeepSeek-V4-Pro-0813": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    "deepseek-ai/DeepSeek-V4.1-Flash": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    "meta-models/Muse-Glimmer-30B": "google/gemma-4-31B-it",
    "meta/muse-spark-open": "Qwen/Qwen3.8-27B-FP8",
    "moonshotai/kimi-k3": "moonshotai/Kimi-K3.1-Pro",
  };

  /** @scenario A model Doubleword retired is not offered while its list still carries it */
  it("offers the replacements only, and keeps the old prices", () => {
    const listed = getPickableProviderModelOptions("doubleword", "chat").map(({ value }) => value);

    for (const [retired, replacement] of Object.entries(RETIRED_TO_REPLACEMENT)) {
      const id = `doubleword/${retired}`;
      expect(listed, id).not.toContain(retired);
      expect(allModelOptions, id).not.toContain(id);
      expect(listed, id).toContain(replacement);
      expect(findModelById(id)[0]?.pricing.inputCostPerToken, id).toBeGreaterThan(0);
      expect(unavailableModelReason({ model: id })).toBe(
        "Doubleword shut this model down on 21 December 2026. Pick a different model.",
      );
    }
    expect(isShutDownModel("moonshotai/kimi-k3")).toBe(false);
  });
});

describe("given the shutdown dates", () => {
  /** @scenario Every shutdown date names a catalogue model */
  it("names a catalogue model on each line", () => {
    expect(modelIdsWithShutdownDate.filter((id) => findModelById(id).length === 0)).toEqual([]);
  });

  /** @scenario "A model that left the catalogue keeps its shutdown date" */
  it("dates the models the catalogue dropped without offering them", () => {
    expect(modelIdsThatLeftTheCatalogue.flatMap((id) => findModelById(id))).toEqual([]);
    for (const id of modelIdsThatLeftTheCatalogue) {
      expect(modelShutdownOf({ modelId: id, today: "2027-02-01" }).isShutDown, id).toBe(true);
      expect(allModelOptions, id).not.toContain(id);
    }
    for (const provider of ["openai", "anthropic", "gemini", "mistral"]) {
      const listed = getPickableProviderModelOptions(provider, "chat").map(({ value }) => value);
      const dropped = modelIdsThatLeftTheCatalogue.map((id) => id.slice(id.indexOf("/") + 1));
      expect(listed.filter((value) => dropped.includes(value))).toEqual([]);
    }
  });

  /** @scenario "A model that left the catalogue keeps its shutdown date" */
  it("names a dropped model in its notice, under the id a call uses", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-30T10:00:00Z") });
    const said = (modelId: string) => {
      const notice = savedModelNoticeOf({ modelId });
      return notice.isDue ? notice.sentence : "";
    };

    expect(said("openai/gpt-3.5-turbo")).toBe(
      "GPT-3.5 Turbo shut down on 23 October 2026. Pick another model.",
    );
    expect(said("mistral/mistral-large-2411")).toBe(
      "Mistral Large 2411 shut down on 31 May 2026. Pick another model.",
    );
    expect(said("azure/gpt-3.5-turbo")).toBe("");
    vi.useRealTimers();
  });

  /** @scenario A model with an announced shutdown date is offered until that day */
  it("counts a model as shut down from its date on, its batch tier with it", () => {
    const on = (modelId: string, today: string) => modelShutdownOf({ modelId, today });

    expect(on("openai/gpt-4o", "2027-01-13")).toEqual({ isShutDown: false });
    expect(on("openai/gpt-4o", "2027-01-14")).toEqual({ isShutDown: true, date: "2027-01-14" });
    expect(on("openai/gpt-4o:batch", "2027-01-14").isShutDown).toBe(true);
  });

  /** @scenario Only the provider that shut a model down stops offering it */
  it("reads the date for the provider that named it only", () => {
    expect(isShutDownModel("anthropic/claude-sonnet-4-5")).toBe(true);
    expect(isShutDownModel("bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0")).toBe(false);
    expect(isShutDownModel("azure/gpt-5")).toBe(false);
  });

  it("lists the models shut down already or within the days asked for", () => {
    const within = (days: number) => modelsShutDownWithin({ days, today: "2026-12-23" });
    const ids = (days: number) => within(days).map(({ modelId }) => modelId);

    expect(ids(0)).toContain("openai/gpt-5");
    expect(ids(0)).not.toContain("openai/gpt-4o");
    expect(ids(30)).toEqual(expect.arrayContaining(["openai/gpt-4o", "openai/gpt-4o:batch"]));
    expect(ids(30)).not.toContain("openai/gpt-5.4-nano");
    expect(within(30)).toContainEqual({
      modelId: "openai/gpt-4o",
      date: "2027-01-14",
      isShutDown: false,
    });
    expect(within(30)).toContainEqual({
      modelId: "openai/gpt-5",
      date: "2026-12-11",
      isShutDown: true,
    });
  });
});

describe("given a model that shuts down on 14 January 2027", () => {
  const modelId = "openai/gpt-4.1-mini";
  const at = (now: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });

  afterEach(() => vi.useRealTimers());

  /** @scenario "A model is announced from 30 days before its shutdown date" */
  it("is upcoming from 30 days before until the day itself", () => {
    const on = (today: string) => upcomingModelShutdownOf({ modelId, today });

    expect(on("2026-12-14")).toEqual({ isUpcoming: false });
    expect(on("2026-12-15")).toEqual({ isUpcoming: true, date: "2027-01-14" });
    expect(on("2027-01-13")).toEqual({ isUpcoming: true, date: "2027-01-14" });
    expect(on("2027-01-14")).toEqual({ isUpcoming: false });
  });

  /** @scenario "A model is announced from 30 days before its shutdown date" */
  it("says the day and what to do, then that it shut down", () => {
    const sentence = "GPT-4.1 Mini shuts down on 14 January 2027. Pick another model before then.";

    at("2026-12-14T10:00:00Z");
    expect(modelShutdownNoticeOf({ modelId })).toEqual({ isDue: false });
    expect(savedModelNoticeOf({ modelId })).toEqual({ isDue: false });

    at("2026-12-15T10:00:00Z");
    expect(modelShutdownNoticeOf({ modelId })).toEqual({
      isDue: true,
      mark: "Shuts down 14 January 2027",
      sentence,
    });
    expect(savedModelNoticeOf({ modelId })).toEqual({ isDue: true, isShutDown: false, sentence });

    at("2027-01-14T10:00:00Z");
    expect(modelShutdownNoticeOf({ modelId })).toEqual({ isDue: false });
    expect(savedModelNoticeOf({ modelId })).toEqual({
      isDue: true,
      isShutDown: true,
      sentence: "GPT-4.1 Mini shut down on 14 January 2027. Pick another model.",
    });
  });
});
