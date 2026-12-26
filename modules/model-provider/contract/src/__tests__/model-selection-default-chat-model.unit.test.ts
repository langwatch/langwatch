/**
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { describe, expect, it } from "vitest";

import { expandLatestAlias } from "../catalog/latest-aliases.ts";
import { allModelOptions } from "../model-options.ts";
import type { ModelProviderEditorValue } from "../model-provider-registry.ts";
import { defaultChatModelOf } from "../model-selection.ts";

const row = (
  provider: string,
  overrides: Partial<ModelProviderEditorValue> = {},
): ModelProviderEditorValue => ({ provider, enabled: true, ...overrides });

const modelOf = (input: Parameters<typeof defaultChatModelOf>[0]) => {
  const start = defaultChatModelOf(input);
  return start.status === "found" ? start.model : start.status;
};

const AZURE = row("azure", {
  customModels: [{ modelId: "judge-deployment", displayName: "Judge", mode: "chat" }],
});

describe("given a project that starts an LLM judge", () => {
  describe("when its default model setting names a model one of its providers offers", () => {
    /** @scenario "A new LLM judge starts on the project's default model" */
    it("starts on that model", () => {
      const providers = [row("openai"), row("anthropic")];
      const latest = expandLatestAlias("anthropic/latest");

      expect(modelOf({ resolved: latest, providers })).toBe(latest);
      expect(modelOf({ resolved: "openai/gpt-4.1", providers })).toBe("openai/gpt-4.1");
    });

    it("starts on the model an alias stands for, which the picker lists", () => {
      const providers = [row("openai"), row("anthropic")];
      const model = modelOf({ resolved: "anthropic/latest", providers });

      expect(model).toBe(expandLatestAlias("anthropic/latest"));
      expect(allModelOptions).toContain(model);
    });
  });

  describe("when no provider offers what its setting resolved to", () => {
    /** @scenario "A new LLM judge starts on a model one of the project's providers offers" */
    it("starts on an Anthropic model when that is the only provider", () => {
      for (const resolved of [undefined, "openai/gpt-6-luna"]) {
        const model = modelOf({ resolved, providers: [row("anthropic")] });

        expect(model).toMatch(/^anthropic\//);
        expect(allModelOptions).toContain(model);
      }
    });

    /** @scenario "A new LLM judge starts on a model one of the project's providers offers" */
    it("starts on the project's own deployment when Azure is the only provider", () => {
      const model = modelOf({ resolved: "openai/gpt-6-luna", providers: [AZURE] });

      expect(model).toBe("azure/judge-deployment");
    });

    /** @scenario "A new LLM judge starts on a model one of the project's providers offers" */
    it("never starts on a disabled provider's deployment", () => {
      const retired = row("azure", {
        enabled: false,
        customModels: [{ modelId: "retired-deployment", displayName: "Retired", mode: "chat" }],
      });

      expect(modelOf({ resolved: undefined, providers: [retired, AZURE] })).toBe(
        "azure/judge-deployment",
      );
      expect(modelOf({ resolved: undefined, providers: [retired] })).toBe("none");
    });

    it("skips a model the provider's own list does not carry", () => {
      const providers = [row("openai", { servedModels: ["gpt-4.1"] })];

      expect(modelOf({ resolved: "openai/gpt-6-luna", providers })).not.toBe("openai/gpt-6-luna");
    });

    it("starts OpenAI on its current fast model", () => {
      expect(modelOf({ resolved: undefined, providers: [row("openai")] })).toBe(
        "openai/gpt-6-luna",
      );
    });
  });

  describe("when it has no enabled provider", () => {
    /** @scenario "A project with no provider is asked to add one before its LLM judge runs" */
    it("names no model", () => {
      const disabled = [row("openai", { enabled: false })];

      expect(modelOf({ resolved: "openai/gpt-6-luna", providers: [] })).toBe("none");
      expect(modelOf({ resolved: undefined, providers: disabled })).toBe("none");
    });
  });
});
