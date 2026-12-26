import type { LLMModelEntry, LLMModelPricing } from "@langwatch/model-provider-contract";

import { settleCatalog } from "../catalog-safe-update.rules.ts";

export function model(id: string, pricing: Partial<LLMModelPricing> = {}): LLMModelEntry {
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

export const catalogOf = (...entries: LLMModelEntry[]): Record<string, LLMModelEntry> =>
  Object.fromEntries(entries.map((entry) => [entry.id, entry]));

export const UNPRICED = { inputCostPerToken: 0, outputCostPerToken: 0 };

/** Settles one model whose pricing changed from `before` to `after`. */
export function settleOne({
  id,
  before,
  after,
  isTierSetFromLitellm = false,
}: {
  id: string;
  before: Partial<LLMModelPricing>;
  after: Partial<LLMModelPricing>;
  isTierSetFromLitellm?: boolean;
}) {
  const { models, update } = settleCatalog({
    previous: catalogOf(model(id, before)),
    generated: catalogOf(model(id, after)),
    overlay: {},
    tiersFromLitellm: new Set(isTierSetFromLitellm ? [id] : []),
  });
  return { pricing: models[id]?.pricing, update };
}
