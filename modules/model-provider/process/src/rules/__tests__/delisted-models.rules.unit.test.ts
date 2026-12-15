import type { LLMModelEntry } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { findDelistedModels } from "../delisted-models.rules.ts";

function entry({ id, provider }: { id: string; provider: string }): LLMModelEntry {
  return {
    id,
    name: id,
    provider,
    pricing: { inputCostPerToken: 1e-6, outputCostPerToken: 2e-6 },
    contextLength: 1000,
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

const listed = entry({ id: "openai/gpt-6", provider: "openai" });
const dropped = entry({ id: "minimax/minimax-m2.1", provider: "minimax" });

describe("findDelistedModels", () => {
  describe("given a previous model no source lists any more", () => {
    /** @scenario The sync keeps a model OpenRouter stopped listing */
    it("keeps it with its last price", () => {
      const kept = findDelistedModels({
        previous: { [listed.id]: listed, [dropped.id]: dropped },
        generated: { [listed.id]: listed },
        overlayIds: new Set(),
      });

      expect(kept).toEqual([dropped]);
    });
  });

  describe("given a Doubleword model Doubleword no longer serves", () => {
    /** @scenario The sync leaves Doubleword models to the Doubleword rule */
    it("leaves it out", () => {
      const doubleword = entry({ id: "doubleword/retired", provider: "doubleword" });

      const kept = findDelistedModels({
        previous: { [doubleword.id]: doubleword },
        generated: {},
        overlayIds: new Set(),
      });

      expect(kept).toEqual([]);
    });
  });

  describe("given a previous model the overlay also defines", () => {
    /** @scenario The sync never carries forward a model the overlay already defines */
    it("leaves it to the overlay", () => {
      const kept = findDelistedModels({
        previous: { [dropped.id]: dropped },
        generated: {},
        overlayIds: new Set([dropped.id]),
      });

      expect(kept).toEqual([]);
    });
  });
});
