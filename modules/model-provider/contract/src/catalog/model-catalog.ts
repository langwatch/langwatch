import type { Named } from "@langwatch/module";
/**
 * Single source of truth for the model catalog. Merges the base `llmModels.json`, regenerated
 * weekly from the upstream price sources, with the hand-curated `llmModels.overlay.json`. Merge
 * rule: the overlay wins on key collision.
 */
import { z } from "zod";

import { bedrockCatalogueIdsOf } from "../model-cost.ts";
import llmModelsRaw from "./model-catalog.json" with { type: "json" };
import llmModelsOverlayRaw from "./model-catalog.overlay.json" with { type: "json" };
import type { LLMModelEntry, LLMModelRegistry } from "./model-catalog.types.ts";
import { isShutDownModel } from "./model-shutdowns.ts";
import {
  bareModelIdOf,
  catalogueVendorsOf,
  providerModelIdOf,
  vendorCatalogueIdsOf,
} from "./provider-catalogue-vendors.ts";

/**
 * The rates a request is priced at once its prompt (fresh input, cache reads and cache writes)
 * passes `promptTokensAbove`. A rate the tier leaves out stays at the base rate.
 */
const modelPricingTierSchemaDefinition = z
  .object({
    promptTokensAbove: z.number().int().positive(),
    inputCostPerToken: z.number().optional(),
    outputCostPerToken: z.number().optional(),
    inputCacheReadPerToken: z.number().optional(),
    inputCacheWritePerToken: z.number().optional(),
    inputCacheWrite1hPerToken: z.number().optional(),
    audioCostPerToken: z.number().optional(),
  })
  .strict();
export interface ModelPricingTierSchema extends Named<typeof modelPricingTierSchemaDefinition> {}
export const modelPricingTierSchema: ModelPricingTierSchema = modelPricingTierSchemaDefinition;
export type LLMModelPricingTier = z.infer<typeof modelPricingTierSchema>;

const modelPricingSchemaDefinition = z
  .object({
    inputCostPerToken: z.number(),
    outputCostPerToken: z.number(),
    inputCacheReadPerToken: z.number().optional(),
    inputCacheWritePerToken: z.number().optional(),
    inputCacheWrite1hPerToken: z.number().optional(),
    imageCostPerToken: z.number().optional(),
    imageOutputCostPerToken: z.number().optional(),
    audioCostPerToken: z.number().optional(),
    audioOutputCostPerToken: z.number().optional(),
    audioCacheReadPerToken: z.number().optional(),
    internalReasoningCostPerToken: z.number().optional(),
    webSearchCostPerQuery: z.number().optional(),
    inputCostPerCharacter: z.number().optional(),
    inputCostPerSecond: z.number().optional(),
    tiers: z.array(modelPricingTierSchema).optional(),
  })
  .strict();
export interface ModelPricingSchema extends Named<typeof modelPricingSchemaDefinition> {}
export const modelPricingSchema: ModelPricingSchema = modelPricingSchemaDefinition;

const modelCatalogEntrySchemaDefinition = z
  .object({
    id: z.string(),
    name: z.string(),
    provider: z.string(),
    pricing: modelPricingSchema,
    contextLength: z.number(),
    maxCompletionTokens: z.number().nullable(),
    supportedParameters: z.array(z.string()),
    defaultParameters: z.record(z.string(), z.unknown()).nullable(),
    modality: z.string(),
    mode: z.enum(["chat", "embedding", "audio", "image"]),
    description: z.string().optional(),
    supportsImageInput: z.boolean(),
    supportsAudioInput: z.boolean(),
    supportsImageOutput: z.boolean(),
    supportsAudioOutput: z.boolean(),
    reasoningConfig: z
      .object({
        supported: z.boolean(),
        parameterName: z.string(),
        allowedValues: z.array(z.enum(["none", "low", "medium", "high", "xhigh", "max"])),
        defaultValue: z.enum(["none", "low", "medium", "high", "xhigh", "max"]),
        canDisable: z.boolean(),
      })
      .optional(),
    outputTokensParameter: z.enum(["max_tokens", "max_completion_tokens"]).optional(),
  })
  .strict();
export interface ModelCatalogEntrySchema extends Named<typeof modelCatalogEntrySchemaDefinition> {}
export const modelCatalogEntrySchema: ModelCatalogEntrySchema = modelCatalogEntrySchemaDefinition;

const modelCatalogSchema = z
  .object({
    updatedAt: z.string(),
    modelCount: z.number(),
    models: z.record(z.string(), modelCatalogEntrySchema),
  })
  .strict();

const modelCatalogOverlaySchema = z
  .object({ models: z.record(z.string(), modelCatalogEntrySchema) })
  .loose();

const base: LLMModelRegistry = modelCatalogSchema.parse(llmModelsRaw);
const overlay = modelCatalogOverlaySchema.parse(llmModelsOverlayRaw);

export const baseModelCatalog = base;
export const overlayModelCatalog = overlay;

// Base first, overlay second so the hand-written correction wins.
const mergedModels: Record<string, LLMModelEntry> = {
  ...base.models,
  ...overlay.models,
};

/** Merged model catalog ready for callers. Same shape as the base
 *  `llmModels.json` but with overlay entries folded in. */
export const llmModels: LLMModelRegistry = {
  updatedAt: base.updatedAt,
  modelCount: Object.keys(mergedModels).length,
  models: mergedModels,
};

/** What the catalogue records about one model's parameters, limits, price and inputs. */
export type ModelMetadata = {
  supportedParameters: string[];
  contextLength: number;
  maxCompletionTokens: number | null;
  defaultParameters: Record<string, unknown> | null;
  pricing: LLMModelEntry["pricing"];
  supportsImageInput: boolean;
  supportsAudioInput: boolean;
  reasoningConfig?: LLMModelEntry["reasoningConfig"];
};

export function pickModelMetadata(modelId: string): ModelMetadata | null {
  const model = [modelId, ...vendorCatalogueIdsOf(modelId)]
    .map((id) => llmModels.models[id])
    .find((entry) => entry !== undefined);
  if (model === undefined) {
    return null;
  }

  return {
    supportedParameters: model.supportedParameters,
    contextLength: model.contextLength,
    maxCompletionTokens: model.maxCompletionTokens,
    defaultParameters: model.defaultParameters,
    pricing: model.pricing,
    supportsImageInput: model.supportsImageInput,
    supportsAudioInput: model.supportsAudioInput,
    ...(model.reasoningConfig ? { reasoningConfig: model.reasoningConfig } : {}),
  };
}

/**
 * The catalogue id of the model a served id runs: the id itself, else its entry under the
 * provider's catalogue vendor or behind a Bedrock profile, else the model an Azure deployment or
 * custom endpoint is named after (trusted for temperature and reasoning, never to refuse media).
 */
export function servedModelIdOf(modelId: string): string {
  const [, provider, name] = /^(azure|custom)\/(.+)$/i.exec(modelId) ?? [];
  const candidates = provider
    ? [`${name}`, `openai/${name}`]
    : [...vendorCatalogueIdsOf(modelId), ...bedrockCatalogueIdsOf(modelId)];
  return [modelId, ...candidates].find((id) => llmModels.models[id] !== undefined) ?? modelId;
}

/** The catalogue entry of the model a served id runs. */
export function pickServedModelMetadata(modelId: string): ModelMetadata | null {
  return pickModelMetadata(servedModelIdOf(modelId));
}

export function getAllModels(): Record<string, LLMModelEntry> {
  return llmModels.models;
}

/** The catalogue entry of a model id, a `<provider>/<id>` call id included (`mistral/…`). */
export function findModelById(modelId: string): LLMModelEntry[] {
  const id = [modelId, ...vendorCatalogueIdsOf(modelId)].find((candidate) =>
    Object.hasOwn(llmModels.models, candidate),
  );
  const entry = id === undefined ? undefined : llmModels.models[id];
  return entry ? [entry] : [];
}

/**
 * Catalogue vendor ids that differ from the provider id a row carries. The catalogue files
 * Mistral models under `mistralai` and Voyage models under `voyageai` (and some under
 * `voyage`), while provider rows use `mistral` and `voyage` — the same mapping the gateway
 * applies in `HOSTED_CATALOG_PREFIXES`. Without it those providers list no catalogue models.
 */
const CATALOG_VENDOR_ALIASES: Record<string, readonly string[]> = {
  mistral: ["mistralai"],
  voyage: ["voyageai"],
};

export function catalogVendorIds(provider: string): readonly string[] {
  return [provider, ...(CATALOG_VENDOR_ALIASES[provider] ?? [])];
}

/** The provider id a catalogue vendor id belongs to: `mistralai` models sit on a `mistral` row. */
export function providerIdForCatalogVendor(vendor: string): string {
  for (const [provider, aliases] of Object.entries(CATALOG_VENDOR_ALIASES)) {
    if (aliases.includes(vendor)) return provider;
  }
  return vendor;
}

const bareCatalogueId = (model: LLMModelEntry): string => bareModelIdOf(model.id);

/** A provider's catalogue models of one mode, once per bare id, under every vendor id it maps. */
function providerModelsOfMode(provider: string, mode: "chat" | "embedding"): LLMModelEntry[] {
  const seen = new Set<string>();
  return getModelsForProvider(provider).filter((model) => {
    const bare = bareCatalogueId(model);
    if (model.mode !== mode || seen.has(bare)) return false;
    seen.add(bare);
    return true;
  });
}

export function getProviderModelOptions(
  provider: string,
  mode: "chat" | "embedding",
): { value: string; label: string }[] {
  return providerModelsOfMode(provider, mode).map((model) => {
    const value = bareCatalogueId(model);
    return { value, label: value };
  });
}

/** The provider's catalogue models a reader may pick, leaving out the ids a call cannot name. */
export function getPickableProviderModelOptions(
  provider: string,
  mode: "chat" | "embedding",
): { value: string; label: string }[] {
  return providerModelsOfMode(provider, mode)
    .filter((model) => isPickableCatalogModel(model.id))
    .map((model) => {
      const value = bareCatalogueId(model);
      return { value, label: value };
    });
}

/** Every catalogue entry a provider serves, under each catalogue vendor id the provider maps. */
export function getModelsForProvider(provider: string): LLMModelEntry[] {
  const vendors = new Set(catalogueVendorsOf(provider));
  return Object.values(llmModels.models).filter((model) => vendors.has(model.provider));
}

export function getAllProviders(): string[] {
  const providers = new Set(Object.values(llmModels.models).map((model) => model.provider));
  return [...providers].toSorted();
}

export function getRegistryMetadata(): { updatedAt: string; modelCount: number } {
  return { updatedAt: llmModels.updatedAt, modelCount: llmModels.modelCount };
}

export const knownVariantSuffixes = ["free", "thinking", "extended", "beta"] as const;

export function hasVariantSuffix(modelId: string): boolean {
  const colonIndex = modelId.lastIndexOf(":");
  if (colonIndex === -1) {
    return false;
  }

  const suffix = modelId.slice(colonIndex + 1);
  if (/^\d+$/.test(suffix)) {
    return false;
  }

  return knownVariantSuffixes.includes(
    suffix.toLowerCase() as (typeof knownVariantSuffixes)[number],
  );
}

/** The batch-priced tier the catalog lists as `<model>:batch`: a price, not a callable model. */
const isBatchTier = (modelId: string): boolean => modelId.endsWith(":batch");

/**
 * The catalog's source names OpenAI's pro reasoning mode as `gpt-<version>-<tier>-pro`
 * (`gpt-6-sol-pro`), which OpenAI does not serve: it answers 404 model_not_found. OpenAI's own
 * pro models carry no tier (`gpt-5.5-pro`).
 */
const isUnservedOpenAITierPro = (modelId: string): boolean =>
  /^openai\/gpt-\d+(?:\.\d+)?-[a-z]+-pro$/.test(modelId);

/**
 * Aggregator names a provider's API serves under another id, with that id from its docs
 * (docs.mistral.ai models overview; Voyage's multimodal model is only on /v1/multimodalembeddings).
 * A name the docs do not settle stays offered.
 */
const SERVED_UNDER_ANOTHER_ID: Readonly<Record<string, string>> = {
  "mistralai/mistral-medium-3": "mistral-medium-2505",
  "mistralai/mistral-medium-3.1": "mistral-medium-2508",
  "mistralai/mistral-nemo": "open-mistral-nemo",
  "mistralai/mistral-saba": "mistral-saba-2502",
  "mistralai/mistral-small-24b-instruct-2501": "mistral-small-2501",
  "mistralai/mistral-small-3.1-24b-instruct": "mistral-small-2503",
  "mistralai/mistral-small-3.2-24b-instruct": "mistral-small-2506",
  "mistralai/mixtral-8x22b-instruct": "open-mixtral-8x22b",
  "mistralai/pixtral-large-2502": "pixtral-large-2411, itself retired on 2026-05-31",
  "mistralai/voxtral-small-24b-2507": "voxtral-small-2507",
  "voyageai/voyage-multimodal-3.5": "voyage-multimodal-3.5 on /v1/multimodalembeddings",
};

/** Whether a model picker may offer this catalog id: a call naming it reaches a real model. */
export function isPickableCatalogModel(modelId: string): boolean {
  return (
    !hasVariantSuffix(modelId) &&
    !isBatchTier(modelId) &&
    !isUnservedOpenAITierPro(modelId) &&
    ![modelId, ...vendorCatalogueIdsOf(modelId)].some((id) =>
      Object.hasOwn(SERVED_UNDER_ANOTHER_ID, id),
    ) &&
    !isShutDownModel(modelId)
  );
}

/**
 * Whether a chat picker may offer this catalog id: its answer is text a chat turn can read.
 * Audio, realtime and image-generation models refuse a plain chat call, and deep research
 * needs a search tool attached to every request. Routers (`openrouter/auto`) stay.
 */
export function isChatSurfaceCatalogModel(modelId: string): boolean {
  if (/deep-research/.test(modelId)) return false;
  const [entry] = findModelById(modelId);
  if (!entry) return true;
  const output = entry.modality.split("->")[1] ?? "";
  if (output.includes("audio")) return false;
  return !output.includes("image") || modelId.startsWith("openrouter/");
}

const pickableModelsByCalledId = new Map<string, { mode: LLMModelEntry["mode"] }>();
for (const [id, model] of Object.entries(llmModels.models)) {
  const called = providerModelIdOf(id);
  if (isPickableCatalogModel(id) && !pickableModelsByCalledId.has(called)) {
    pickableModelsByCalledId.set(called, { mode: model.mode });
  }
}

/** Every pickable catalogue model by the id a call names it by (`mistral/…`, not `mistralai/…`). */
export const allLitellmModels: Record<string, { mode: "chat" | "embedding" | "audio" | "image" }> =
  Object.fromEntries(pickableModelsByCalledId);

/** Ids the overlay overrides in the base catalog. The weekly price audit
 *  reports these so an override that is no longer needed gets retired. */
export const overlayOverriddenModelIds: string[] = Object.keys(overlay.models)
  .filter((id) => id in base.models)
  .toSorted();
