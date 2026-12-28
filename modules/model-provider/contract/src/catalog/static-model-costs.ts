import type { ModelCostRate, ModelCostRateTier } from "../model-provider.ts";
import { AZURE_VOICE_PRICES } from "./azure-voice-prices.ts";
import { isCodexModel } from "./codex-restrictions.ts";
import { DECISION_MODELS, GATEWAY_ONLY_DECISION_MODELS } from "./decision-models.ts";
import { GEMINI_LIVE_PART_PRICES } from "./gemini-live-prices.ts";
import { llmModels } from "./model-catalog.ts";
import type { LLMModelEntry, LLMModelPricing } from "./model-catalog.types.ts";

const ANTHROPIC_MODEL_ID = /^~?anthropic\//;
const OPENAI_AUDIO_MODEL_ID = /^~?openai\/(gpt-audio|gpt-realtime)/;

export function deriveCacheWrite1hRate(
  modelId: string,
  pricing: {
    inputCostPerToken?: number;
    inputCacheWritePerToken?: number;
    inputCacheWrite1hPerToken?: number;
  },
): number | undefined {
  if (pricing.inputCacheWrite1hPerToken != null) {
    return pricing.inputCacheWrite1hPerToken;
  }
  if (
    !ANTHROPIC_MODEL_ID.test(modelId) ||
    pricing.inputCacheWritePerToken == null ||
    pricing.inputCostPerToken == null
  ) {
    return void 0;
  }

  return pricing.inputCostPerToken * 2;
}

export function deriveAudioOutputRate(
  modelId: string,
  pricing: {
    audioCostPerToken?: number;
    audioOutputCostPerToken?: number;
  },
): number | undefined {
  if (pricing.audioOutputCostPerToken != null) {
    return pricing.audioOutputCostPerToken;
  }
  if (!OPENAI_AUDIO_MODEL_ID.test(modelId) || pricing.audioCostPerToken == null) {
    return void 0;
  }

  return pricing.audioCostPerToken * 2;
}

/**
 * Drops negative rates. The upstream catalog marks a router, which has no rate of its own,
 * with -1 per token; read as a price that bills every routed token below zero. Partial
 * because the dropped keys include the two the catalog type marks as required.
 */
export function withoutNegativeRates(pricing: LLMModelPricing): Partial<LLMModelPricing> {
  return Object.fromEntries(
    Object.entries(pricing).filter(([, rate]) => !(typeof rate === "number" && rate < 0)),
  );
}

/** A router: the catalog states at least one rate for it and every stated rate is negative. */
export function isVariablePriceRouter(pricing: LLMModelPricing | undefined): boolean {
  const rates = Object.values(pricing ?? {}).filter(
    (rate): rate is number => typeof rate === "number",
  );
  return rates.length > 0 && rates.every((rate) => rate < 0);
}

let cachedRates: readonly ModelCostRate[] | null = null;

export function getStaticModelCostRates(): readonly ModelCostRate[] {
  cachedRates ??= catalogCostRatesOf(llmModels.models);
  return cachedRates;
}

/** The rates calls are priced with, for a given set of catalogue entries. */
export function catalogCostRatesOf(
  models: Record<string, LLMModelEntry>,
): readonly ModelCostRate[] {
  return Object.entries(models)
    .flatMap(([modelId, catalogModel]): ModelCostRate[] => {
      const model = { pricing: withoutNegativeRates(catalogModel.pricing) };
      if (isCodexModel(modelId) || !hasPrice(model.pricing)) {
        return [];
      }

      return [
        {
          model: modelId,
          regex: modelPattern(modelId),
          inputCostPerToken: model.pricing.inputCostPerToken ?? 0,
          outputCostPerToken: model.pricing.outputCostPerToken ?? 0,
          cacheReadCostPerToken: model.pricing.inputCacheReadPerToken,
          cacheCreationCostPerToken: model.pricing.inputCacheWritePerToken,
          cacheCreation1hCostPerToken: deriveCacheWrite1hRate(modelId, model.pricing),
          inputAudioCostPerToken: model.pricing.audioCostPerToken,
          outputAudioCostPerToken: deriveAudioOutputRate(modelId, model.pricing),
          cacheReadAudioCostPerToken: model.pricing.audioCacheReadPerToken,
          inputImageCostPerToken: model.pricing.imageCostPerToken,
          outputImageCostPerToken: model.pricing.imageOutputCostPerToken,
          inputCostPerCharacter: model.pricing.inputCostPerCharacter,
          inputCostPerSecond: model.pricing.inputCostPerSecond,
          webSearchCostPerQuery: model.pricing.webSearchCostPerQuery,
          ...(model.pricing.tiers?.length ? { tiers: rateTiersOf(model.pricing.tiers) } : {}),
        },
      ];
    })
    .filter((rate, _index, all) => {
      const base = rate.model.split(":")[0];
      return !(
        rate.model.includes(":") &&
        base !== void 0 &&
        all.some((candidate) => candidate.model === base)
      );
    })
    .filter((rate) => !rate.model.includes("openrouter/"))
    .concat(decisionModelGatewayRates(), geminiLivePartRates(), azureVoiceRates())
    .toSorted(compareSpecificity);
}

const TOKENS_PER_MILLION = 1_000_000;

/** A decision model the gateway relays, priced as `<provider>/<providerModel>`. */
function decisionModelGatewayRates(): ModelCostRate[] {
  const offered = DECISION_MODELS.flatMap(({ provider, providerModel, gatewayPrice }) =>
    gatewayPrice && providerModel ? [{ provider, names: [providerModel], gatewayPrice }] : [],
  );
  return [...offered, ...GATEWAY_ONLY_DECISION_MODELS].flatMap(
    ({ provider, names, gatewayPrice }) =>
      names.map((name) => ({
        model: `${provider}/${name}`,
        regex: modelPattern(`${provider}/${name}`),
        inputCostPerToken: gatewayPrice.usdPerMillionInputTokens / TOKENS_PER_MILLION,
        outputCostPerToken: gatewayPrice.usdPerMillionOutputTokens / TOKENS_PER_MILLION,
      })),
  );
}

/** The parts of a Google live voice session that are not audio seconds. */
function geminiLivePartRates(): ModelCostRate[] {
  return Object.entries(GEMINI_LIVE_PART_PRICES).map(([name, price]) => ({
    model: `gemini/${name}`,
    regex: modelPattern(`gemini/${name}`),
    ...price,
  }));
}

/**
 * Voice models as Azure prices them. The pattern requires the `azure/` prefix, so the same model
 * named without it, or as OpenAI's, never takes Azure's rate.
 */
function azureVoiceRates(): ModelCostRate[] {
  return Object.entries(AZURE_VOICE_PRICES).map(([name, price]) => ({
    model: `azure/${name}`,
    regex: modelPattern(`azure/${name}`).replace("^(azure\\/)?", "^azure\\/"),
    ...price,
  }));
}

/** The catalogue's tiers in the rate's words, lowest threshold first. */
function rateTiersOf(tiers: NonNullable<LLMModelPricing["tiers"]>): ModelCostRateTier[] {
  return tiers
    .map((tier) => ({
      promptTokensAbove: tier.promptTokensAbove,
      inputCostPerToken: tier.inputCostPerToken,
      outputCostPerToken: tier.outputCostPerToken,
      cacheReadCostPerToken: tier.inputCacheReadPerToken,
      cacheCreationCostPerToken: tier.inputCacheWritePerToken,
      cacheCreation1hCostPerToken: tier.inputCacheWrite1hPerToken,
      inputAudioCostPerToken: tier.audioCostPerToken,
    }))
    .toSorted((left, right) => left.promptTokensAbove - right.promptTokensAbove);
}

let cachedThresholds: readonly number[] | null = null;

/**
 * Every prompt size at which some catalogue model changes rate, ascending. Calls whose prompts
 * pass the same number of these share their tier on every model, so a sum of them prices exactly.
 */
export function pricingTierThresholds(): readonly number[] {
  cachedThresholds ??= [
    ...new Set(
      getStaticModelCostRates().flatMap((rate) =>
        (rate.tiers ?? []).map((tier) => tier.promptTokensAbove),
      ),
    ),
  ].toSorted((left, right) => left - right);
  return cachedThresholds;
}

function hasPrice(pricing: {
  inputCostPerToken?: number;
  outputCostPerToken?: number;
  inputCostPerCharacter?: number;
  inputCostPerSecond?: number;
  audioCostPerToken?: number;
  imageCostPerToken?: number;
  imageOutputCostPerToken?: number;
}): boolean {
  return (
    pricing.inputCostPerToken != null ||
    pricing.outputCostPerToken != null ||
    pricing.inputCostPerCharacter != null ||
    pricing.inputCostPerSecond != null ||
    pricing.audioCostPerToken != null ||
    pricing.imageCostPerToken != null ||
    pricing.imageOutputCostPerToken != null
  );
}

function modelPattern(modelId: string): string {
  const [vendor, ...modelParts] = modelId.split("/");
  const hasVendor = modelParts.length > 0;
  const modelName = hasVendor ? modelParts.join("/") : modelId;
  const escapedModel = escapeStringRegexp(modelName)
    .replaceAll("\\x2d", "-")
    .replaceAll("\\-", "-")
    .replace("vertex_ai", "(vertex_ai|vertexai)")
    .replaceAll("\\.", "[.-]")
    .replace(/(\d)-(\d)/g, "$1[.-]$2");
  if (!hasVendor || vendor === void 0) {
    return `^${escapedModel}`;
  }

  const escapedVendor = escapeStringRegexp(vendor).replaceAll("\\x2d", "-").replaceAll("\\-", "-");
  return `^(${escapedVendor}\\/)?${escapedModel}`;
}

function escapeStringRegexp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&").replace(/-/g, "\\x2d");
}

function compareSpecificity(left: ModelCostRate, right: ModelCostRate): number {
  const leftKey = modelSpecificityKey(left.model);
  const rightKey = modelSpecificityKey(right.model);

  return (
    rightKey.length - leftKey.length ||
    Number(left.model.includes("/")) - Number(right.model.includes("/"))
  );
}

function modelSpecificityKey(model: string): string {
  return model.includes("/") ? model.split("/").slice(1).join("/") : model;
}
