import safe from "safe-regex2";

import {
  modelCostEstimateInputSchema,
  type ModelCost,
  type ModelCostEstimateInput,
  type ModelCostRate,
  type ModelCostRateTier,
} from "./model-provider.ts";

/** The rate tiers leave base: everything but the tier list itself. */
type BaseRate = Omit<ModelCostRate, "tiers">;

/**
 * The rates one call is priced at: the base rate overlaid by the highest tier its prompt passes.
 * Spec: modules/model-provider/specs/model-price-long-context-tiers.feature
 */
function rateForPromptSize({
  rate,
  promptTokens,
}: {
  rate: ModelCostRate;
  promptTokens: number;
}): BaseRate {
  const { tiers, ...base } = rate;
  const tier = (tiers ?? []).reduce<ModelCostRateTier | undefined>(
    (highest, candidate) =>
      promptTokens > candidate.promptTokensAbove &&
      (!highest || candidate.promptTokensAbove > highest.promptTokensAbove)
        ? candidate
        : highest,
    undefined,
  );
  if (!tier) return base;
  return {
    ...base,
    inputCostPerToken: tier.inputCostPerToken ?? base.inputCostPerToken,
    outputCostPerToken: tier.outputCostPerToken ?? base.outputCostPerToken,
    cacheReadCostPerToken: tier.cacheReadCostPerToken ?? base.cacheReadCostPerToken,
    cacheCreationCostPerToken: tier.cacheCreationCostPerToken ?? base.cacheCreationCostPerToken,
    cacheCreation1hCostPerToken:
      tier.cacheCreation1hCostPerToken ?? base.cacheCreation1hCostPerToken,
    inputAudioCostPerToken: tier.inputAudioCostPerToken ?? base.inputAudioCostPerToken,
  };
}

const ATTR = {
  cacheReadTokens: "gen_ai.usage.cache_read.input_tokens",
  cacheCreationTokens: "gen_ai.usage.cache_creation.input_tokens",
  cacheCreation1hTokens: "gen_ai.usage.cache_creation_1h.input_tokens",
  inputCharacters: "gen_ai.usage.input_chars",
  audioSeconds: "gen_ai.usage.audio_seconds",
  inputAudioTokens: "gen_ai.usage.input_audio_tokens",
  outputAudioTokens: "gen_ai.usage.output_audio_tokens",
  inputImageTokens: "gen_ai.usage.input_image_tokens",
  outputImageTokens: "gen_ai.usage.output_image_tokens",
  customInputRate: "langwatch.model.inputCostPerToken",
  customOutputRate: "langwatch.model.outputCostPerToken",
  customCacheReadRate: "langwatch.model.cacheReadCostPerToken",
  customCacheCreationRate: "langwatch.model.cacheCreationCostPerToken",
  customCacheCreation1hRate: "langwatch.model.cacheCreation1hCostPerToken",
  explicitCost: "langwatch.span.cost",
  responseModel: "gen_ai.response.model",
  requestModel: "gen_ai.request.model",
  spanType: "langwatch.span.type",
  output: "langwatch.output",
} as const;

const coerceToNumber = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One observed invocation priced under ONE rate. Exported because the cost-rule preview prices
 * its sample spans under the rate a customer is still typing, which has no catalogue entry to
 * look up.
 */
export const computeCost = (input: {
  rate: ModelCostRate;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheCreation1hTokens: number;
  inputAudioTokens: number;
  outputAudioTokens: number;
  /** The part of `cacheReadTokens` that was audio, read at its own rate where one is known. */
  cacheReadAudioTokens?: number;
  // Image tokens, billed at their own rates by the token-priced image
  // models. DISJOINT from `inputTokens` / `outputTokens`, the same
  // exclusive split as the audio buckets, so each token prices once. There
  // is no text fallback: a model with no image rate prices them at zero.
  inputImageTokens?: number;
  outputImageTokens?: number;
  inputCharacters?: number;
  audioSeconds?: number;
  /** Web search tool calls, each billed a flat rate on top of the tokens. */
  webSearchRequests?: number;
  /** One call's prompt size when the counts sum calls sharing a tier; 0 prices base. */
  promptTokensForTier?: number;
}): number | undefined => {
  const cacheWrite1h = Math.max(0, input.cacheCreation1hTokens);
  const cacheWriteTotal = Math.max(Math.max(0, input.cacheCreationTokens), cacheWrite1h);
  const promptTokens =
    input.promptTokensForTier ??
    input.inputTokens +
      input.cacheReadTokens +
      cacheWriteTotal +
      input.inputAudioTokens +
      (input.inputImageTokens ?? 0);
  const rate = rateForPromptSize({ rate: input.rate, promptTokens });
  const hasAnyRate =
    !!rate.inputCostPerToken ||
    !!rate.outputCostPerToken ||
    !!rate.inputCostPerCharacter ||
    !!rate.inputCostPerSecond ||
    !!rate.cacheReadCostPerToken ||
    !!rate.cacheCreationCostPerToken ||
    !!rate.cacheCreation1hCostPerToken ||
    !!rate.inputAudioCostPerToken ||
    !!rate.outputAudioCostPerToken ||
    !!rate.cacheReadAudioCostPerToken ||
    !!rate.inputImageCostPerToken ||
    !!rate.outputImageCostPerToken ||
    !!rate.webSearchCostPerQuery;
  if (!hasAnyRate) return undefined;

  const inputRate = rate.inputCostPerToken ?? 0;
  const outputRate = rate.outputCostPerToken ?? 0;
  const inputAudioRate = rate.inputAudioCostPerToken ?? inputRate;
  const outputAudioRate = rate.outputAudioCostPerToken ?? outputRate;
  const cacheReadRate = rate.cacheReadCostPerToken ?? inputRate;
  // Cached audio on a model with no cache rate at all is audio like any other.
  const cacheReadAudioRate =
    rate.cacheReadAudioCostPerToken ?? rate.cacheReadCostPerToken ?? inputAudioRate;
  const cacheReadAudio = Math.min(
    Math.max(0, input.cacheReadAudioTokens ?? 0),
    input.cacheReadTokens,
  );
  const cacheCreationRate = rate.cacheCreationCostPerToken ?? inputRate;
  const cacheCreation1hRate = rate.cacheCreation1hCostPerToken ?? cacheCreationRate;

  // One billing unit per rate: a span can report tokens, characters and a duration at once,
  // and pricing more than one of them charges the same request twice. Tokens win, then
  // characters, then seconds.
  const isTokenPriced =
    !!rate.inputCostPerToken ||
    !!rate.outputCostPerToken ||
    !!rate.cacheReadCostPerToken ||
    !!rate.cacheCreationCostPerToken ||
    !!rate.cacheCreation1hCostPerToken ||
    !!rate.inputAudioCostPerToken ||
    !!rate.outputAudioCostPerToken ||
    !!rate.inputImageCostPerToken ||
    !!rate.outputImageCostPerToken;
  const characterRate = isTokenPriced ? 0 : (rate.inputCostPerCharacter ?? 0);
  const secondRate = isTokenPriced || characterRate ? 0 : (rate.inputCostPerSecond ?? 0);

  return (
    input.inputTokens * inputRate +
    input.outputTokens * outputRate +
    input.inputAudioTokens * inputAudioRate +
    input.outputAudioTokens * outputAudioRate +
    (input.inputImageTokens ?? 0) * (rate.inputImageCostPerToken ?? 0) +
    (input.outputImageTokens ?? 0) * (rate.outputImageCostPerToken ?? 0) +
    (input.cacheReadTokens - cacheReadAudio) * cacheReadRate +
    cacheReadAudio * cacheReadAudioRate +
    cacheWrite1h * cacheCreation1hRate +
    (cacheWriteTotal - cacheWrite1h) * cacheCreationRate +
    (input.inputCharacters ?? 0) * characterRate +
    (input.audioSeconds ?? 0) * secondRate +
    (input.webSearchRequests ?? 0) * (rate.webSearchCostPerQuery ?? 0)
  );
};

export const normalizeModelName = (model: string): string => {
  let normalized = model.toLowerCase();
  for (const [from, to] of Object.entries({
    "deepseek-ai/": "deepseek/",
    "minimaxai/": "minimax/",
    "zai-org/": "z-ai/",
    "zhipu-ai/": "z-ai/",
  })) {
    if (normalized.startsWith(from)) {
      normalized = normalized.replace(from, to);
      break;
    }
  }
  for (const suffix of ["-fp8", "-gptq", "-awq", "-gguf", "-int4", "-int8"]) {
    if (normalized.endsWith(suffix)) return normalized.slice(0, -suffix.length);
  }
  return normalized;
};

const regexCache = new Map<string, RegExp | null>();
const REGEX_CACHE_MAX_ENTRIES = 5_000;

const buildSafeRegex = (pattern: string): RegExp | null => {
  const cached = regexCache.get(pattern);
  if (cached !== undefined) return cached;

  let compiled: RegExp | null;
  try {
    const regex = new RegExp(pattern);
    compiled = safe(regex) ? regex : null;
  } catch {
    compiled = null;
  }
  if (regexCache.size >= REGEX_CACHE_MAX_ENTRIES) regexCache.clear();
  regexCache.set(pattern, compiled);
  return compiled;
};

/**
 * The winning rate (`null` for none) per model name, kept per cost list and keyed by the list
 * itself. A cost list is immutable once passed in: build a new array to change a price.
 */
type RememberedMatches = Map<string, ModelCostRate | null>;
const costListMatches = new WeakMap<readonly ModelCostRate[], RememberedMatches>();
const MATCHES_PER_COST_LIST_MAX_ENTRIES = 2_000;
/** Longer names are matched but not remembered, so span-supplied names cannot grow the memory. */
const REMEMBERED_MODEL_NAME_MAX_LENGTH = 256;

const matchesFor = (costs: readonly ModelCostRate[]): RememberedMatches => {
  let matches = costListMatches.get(costs);
  if (!matches) {
    matches = new Map();
    costListMatches.set(costs, matches);
  }
  return matches;
};

const findModelCost = (
  model: string,
  costs: readonly ModelCostRate[],
): ModelCostRate | undefined => {
  // The name comes from a span: a loop with a cap, so thousands of slashes cost no more than eight.
  let part = model;
  for (let walked = 1; walked <= MODEL_NAME_PARTS_WALKED; walked++) {
    const candidate = part;
    const matched = costs.find((cost) => buildSafeRegex(cost.regex)?.test(candidate));
    if (matched || !part.includes("/")) return matched;
    part = part.slice(part.indexOf("/") + 1);
  }
  return undefined;
};

/** Real model names hold at most four slashes (`bedrock/arn:…:inference-profile/<id>` has two). */
const MODEL_NAME_PARTS_WALKED = 8;

/** `[bedrock/]arn:<partition>:bedrock:<region>:<account>:<resource type>/<resource id>`. */
const BEDROCK_ARN = /^(?:bedrock\/)?arn:aws[\w-]*:bedrock:[^:/]*:[^:/]*:([\w-]+)\/(.+)$/i;
/** The ARN types whose resource id is a model id. Any other ARN names no model. */
const MODEL_NAMING_ARN_TYPES = new Set(["foundation-model", "inference-profile"]);

/**
 * A model id with a Bedrock ARN read away: `bedrock/<model id>` for a foundation model or inference
 * profile ARN, `undefined` for an ARN that names no model (an application inference profile, a
 * provisioned or custom model), the id itself otherwise. specs/trace-processing/bedrock-*.feature
 */
export function normalizeBedrockArn(model: string): string | undefined {
  if (!model.includes("arn:")) return model;
  const [, type, id] = BEDROCK_ARN.exec(model) ?? [];
  if (type === undefined || id === undefined) return model;
  return MODEL_NAMING_ARN_TYPES.has(type.toLowerCase()) ? `bedrock/${id}` : undefined;
}

export const normalizeBedrockModelId = (model: string): string =>
  unwrapBedrockModelId({ model, keepVersion: false });

function unwrapBedrockModelId({ model, keepVersion }: { model: string; keepVersion: boolean }) {
  let normalized = model.replace(/^bedrock\//i, "");
  normalized = normalized.replace(/:[0-9a-z.]+$/i, "");
  if (!keepVersion) normalized = normalized.replace(/-v\d+$/i, "");
  normalized = normalized.replace(/^[a-z]{2,}(?:-[a-z0-9]+)*\.(?=[a-z]+\.)/i, "");
  const firstDot = normalized.indexOf(".");
  if (firstDot > 0 && !normalized.slice(0, firstDot).includes("/")) {
    normalized = normalized.slice(0, firstDot) + "/" + normalized.slice(firstDot + 1);
  }
  return normalized;
}

/**
 * The catalogue ids a Bedrock served id may stand for, best first: the normalized id, then without
 * its release date, then keeping the model's own version suffix (Nova's `-v1`). Empty for others.
 */
export const bedrockCatalogueIdsOf = (servedId: string): string[] => {
  const model = normalizeBedrockArn(servedId);
  if (model === undefined || !/^bedrock\//i.test(model)) return [];
  const normalized = normalizeBedrockModelId(model);
  const versioned = unwrapBedrockModelId({ model, keepVersion: true });
  const candidates = [normalized, normalized.replace(/-\d{8}$/, ""), versioned];
  return [...new Set(candidates)];
};

/**
 * The one model-name matching cascade: raw, then normalized, then with the provider subtype
 * stripped, then with a Bedrock envelope normalized away — each of those four candidates first
 * as given and then normalized, and each lookup falling back through `/`-separated prefixes.
 */
export const findMatchingModelCost = (
  model: string,
  costs: readonly ModelCostRate[],
): ModelCostRate[] => {
  const matches = matchesFor(costs);
  // `null` remembers a miss, so an unknown model is not rescanned on every span.
  let match = matches.get(model);
  if (match !== undefined) {
    // Re-insert on a hit, so the least recently used name is the one a full list drops.
    matches.delete(model);
    matches.set(model, match);
  } else {
    match = findModelCostOfAnyId({ model, costs }) ?? null;
    if (model.length > REMEMBERED_MODEL_NAME_MAX_LENGTH) return match ? [match] : [];
    // Drop the least recently used name only, so a burst of new names never flushes busy ones.
    const oldest =
      matches.size >= MATCHES_PER_COST_LIST_MAX_ENTRIES ? matches.keys().next() : undefined;
    if (oldest && !oldest.done) matches.delete(oldest.value);
    matches.set(model, match);
  }
  return match ? [match] : [];
};

/**
 * A project's own cost rule for a model: as {@link findMatchingModelCost}, and for an ARN a rule
 * on the part after any `/` matches too, as the rules have always been read. The catalogue never
 * gets that fallback: it would guess an opaque ARN's model (bedrock-model-cost-matching.feature).
 */
export const findMatchingOwnCostRule = (
  model: string,
  rules: readonly ModelCostRate[],
): ModelCostRate[] => {
  const matched = findMatchingModelCost(model, rules);
  if (matched.length > 0 || normalizeBedrockArn(model) === model) return matched;
  const remembered = ownRuleMatchesFor(rules);
  let onAPart = remembered.get(model);
  if (onAPart === undefined) {
    onAPart = findModelCost(model, rules) ?? null;
    if (remembered.size >= MATCHES_PER_COST_LIST_MAX_ENTRIES) remembered.clear();
    if (model.length <= REMEMBERED_MODEL_NAME_MAX_LENGTH) remembered.set(model, onAPart);
  }
  return onAPart ? [onAPart] : [];
};

/** The part-after-a-slash matches of an own rule list, remembered as the main lookup's are. */
const ownRuleMatches = new WeakMap<readonly ModelCostRate[], RememberedMatches>();
const ownRuleMatchesFor = (rules: readonly ModelCostRate[]): RememberedMatches => {
  let matches = ownRuleMatches.get(rules);
  if (!matches) {
    matches = new Map();
    ownRuleMatches.set(rules, matches);
  }
  return matches;
};

/** An ARN is priced by a rule written for the full ARN, else as the model it names: no guess. */
function findModelCostOfAnyId({
  model,
  costs,
}: {
  model: string;
  costs: readonly ModelCostRate[];
}): ModelCostRate | undefined {
  const named = normalizeBedrockArn(model);
  if (named === model) return findModelCostOfPlainId({ model, costs });
  const arn = model.replace(/^bedrock\//i, "");
  const ruleForTheArn = costs.find((cost) => {
    const regex = buildSafeRegex(cost.regex);
    return regex !== null && (regex.test(model) || regex.test(arn));
  });
  if (ruleForTheArn || named === undefined) return ruleForTheArn;
  return findModelCostOfPlainId({ model: named, costs });
}

function findModelCostOfPlainId({
  model,
  costs,
}: {
  model: string;
  costs: readonly ModelCostRate[];
}): ModelCostRate | undefined {
  return (
    findCandidateModelCost({ candidate: model, costs }) ??
    findSubtypeStrippedModelCost({ model, costs }) ??
    findBedrockModelCost({ model, costs })
  );
}

function findCandidateModelCost({
  candidate,
  costs,
}: {
  candidate: string;
  costs: readonly ModelCostRate[];
}): ModelCostRate | undefined {
  const raw = findModelCost(candidate, costs);
  if (raw) return raw;
  const normalized = normalizeModelName(candidate);
  return normalized === candidate ? undefined : findModelCost(normalized, costs);
}

function findSubtypeStrippedModelCost({
  model,
  costs,
}: {
  model: string;
  costs: readonly ModelCostRate[];
}): ModelCostRate | undefined {
  const slash = model.indexOf("/");
  if (slash === -1) return undefined;
  const provider = model.slice(0, slash);
  if (!provider.includes(".")) return undefined;
  return findCandidateModelCost({ candidate: provider.split(".")[0] + model.slice(slash), costs });
}

function findBedrockModelCost({
  model,
  costs,
}: {
  model: string;
  costs: readonly ModelCostRate[];
}): ModelCostRate | undefined {
  for (const candidate of bedrockCatalogueIdsOf(model)) {
    const found = findCandidateModelCost({ candidate, costs });
    if (found) return found;
  }
  const bedrock = normalizeBedrockModelId(model);
  return bedrock === model ? undefined : findCandidateModelCost({ candidate: bedrock, costs });
}

/**
 * The one canonical priority cascade used by every model-priced span.
 * Custom rates arrive as immutable span attributes, while platform rates come
 * from the Model Provider catalog passed by the owning service.
 */
export const estimateModelCost = (
  input: ModelCostEstimateInput,
  staticCosts: readonly ModelCostRate[],
): number => {
  const parsed = modelCostEstimateInputSchema.parse(input);
  const attrs = parsed.attrs;
  const inputTokens = parsed.promptTokens ?? 0;
  const outputTokens = parsed.completionTokens ?? 0;
  const cacheReadTokens = Math.max(0, coerceToNumber(attrs[ATTR.cacheReadTokens]) ?? 0);
  const cacheCreationTokens = Math.max(0, coerceToNumber(attrs[ATTR.cacheCreationTokens]) ?? 0);
  const cacheCreation1hTokens = Math.max(0, coerceToNumber(attrs[ATTR.cacheCreation1hTokens]) ?? 0);
  const inputCharacters = Math.max(0, coerceToNumber(attrs[ATTR.inputCharacters]) ?? 0);
  const audioSeconds = Math.max(0, coerceToNumber(attrs[ATTR.audioSeconds]) ?? 0);
  const inputAudioTokens = Math.max(0, coerceToNumber(attrs[ATTR.inputAudioTokens]) ?? 0);
  const outputAudioTokens = Math.max(0, coerceToNumber(attrs[ATTR.outputAudioTokens]) ?? 0);
  // Image token counts, the same disjoint split as the audio buckets. A
  // generated 1024x1024 image is about 1600 output image tokens at $30 to
  // $40 per million, which is most of what an image call costs.
  const inputImageTokens = Math.max(0, coerceToNumber(attrs[ATTR.inputImageTokens]) ?? 0);
  const outputImageTokens = Math.max(0, coerceToNumber(attrs[ATTR.outputImageTokens]) ?? 0);

  const resolvedModel = pricedModelName(parsed);

  const customInputRate = coerceToNumber(attrs[ATTR.customInputRate]);
  const customOutputRate = coerceToNumber(attrs[ATTR.customOutputRate]);
  if (customInputRate !== null || customOutputRate !== null) {
    const customCacheReadRate = coerceToNumber(attrs[ATTR.customCacheReadRate]);
    const customCacheCreationRate = coerceToNumber(attrs[ATTR.customCacheCreationRate]);
    const customCacheCreation1hRate = coerceToNumber(attrs[ATTR.customCacheCreation1hRate]);

    // A custom rule states text and cache rates and has no image rates to
    // state, so the registry's image rates fill those two buckets: the
    // override prices what it names, the registry prices the pixels. An
    // override whose every rate is zero is a deliberate "this model is free"
    // and takes no fill, or a free model would start charging for images.
    const overridePricesSomething = [
      customInputRate,
      customOutputRate,
      customCacheReadRate,
      customCacheCreationRate,
      customCacheCreation1hRate,
    ].some((rate) => (rate ?? 0) > 0);
    const registryImageRates =
      overridePricesSomething && resolvedModel
        ? findMatchingModelCost(resolvedModel, staticCosts)[0]
        : undefined;

    return (
      computeCost({
        rate: {
          model: "",
          regex: "",
          inputCostPerToken: customInputRate ?? 0,
          outputCostPerToken: customOutputRate ?? 0,
          cacheReadCostPerToken: customCacheReadRate ?? undefined,
          cacheCreationCostPerToken: customCacheCreationRate ?? undefined,
          cacheCreation1hCostPerToken: customCacheCreation1hRate ?? undefined,
          inputImageCostPerToken: registryImageRates?.inputImageCostPerToken,
          outputImageCostPerToken: registryImageRates?.outputImageCostPerToken,
        },
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheCreationTokens,
        cacheCreation1hTokens,
        inputAudioTokens,
        outputAudioTokens,
        inputImageTokens,
        outputImageTokens,
      }) ?? 0
    );
  }

  const explicitCost = coerceToNumber(attrs[ATTR.explicitCost]);
  if (explicitCost !== null && explicitCost > 0) return explicitCost;

  const hasUsage = hasCostableUsage(parsed);
  const matched =
    resolvedModel && hasUsage ? findMatchingModelCost(resolvedModel, staticCosts)[0] : undefined;
  const computed = matched
    ? (computeCost({
        rate: matched,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheCreationTokens,
        cacheCreation1hTokens,
        inputAudioTokens,
        outputAudioTokens,
        inputImageTokens,
        outputImageTokens,
        inputCharacters,
        audioSeconds,
        ...(parsed.promptTokensForTier === undefined
          ? {}
          : { promptTokensForTier: parsed.promptTokensForTier }),
      }) ?? 0)
    : 0;
  if (computed > 0) return computed;

  if (attrs[ATTR.spanType] === "guardrail") return guardrailReportedCost(attrs[ATTR.output]);

  return 0;
};

/**
 * The model a span is priced as: the caller's, then the response model, then the request model.
 * The empty string when the span names none.
 */
function pricedModelName(parsed: ModelCostEstimateInput): string {
  const responseModel = parsed.attrs[ATTR.responseModel];
  const requestModel = parsed.attrs[ATTR.requestModel];
  return (
    parsed.model ??
    (typeof responseModel === "string" ? responseModel : undefined) ??
    (typeof requestModel === "string" ? requestModel : undefined) ??
    ""
  );
}

/** Whether the span reports any quantity a rate could price. */
function hasCostableUsage(parsed: ModelCostEstimateInput): boolean {
  const quantity = (key: string): number => coerceToNumber(parsed.attrs[key]) ?? 0;
  return (
    (parsed.promptTokens ?? 0) > 0 ||
    (parsed.completionTokens ?? 0) > 0 ||
    [
      ATTR.cacheReadTokens,
      ATTR.cacheCreationTokens,
      ATTR.cacheCreation1hTokens,
      ATTR.inputCharacters,
      ATTR.audioSeconds,
      ATTR.inputAudioTokens,
      ATTR.outputAudioTokens,
      ATTR.inputImageTokens,
      ATTR.outputImageTokens,
    ].some((key) => quantity(key) > 0)
  );
}

/**
 * Whether a span used a model that no rule of {@link estimateModelCost} prices: it reports usage,
 * carries no custom rate and no explicit cost, and its model matches no catalogue rate. A model
 * priced at zero (a free override or a free catalogue entry) is priced, so it is not counted.
 */
export const isModelCostUnpriced = ({
  input,
  staticCosts,
}: {
  input: ModelCostEstimateInput;
  staticCosts: readonly ModelCostRate[];
}): boolean => {
  const parsed = modelCostEstimateInputSchema.parse(input);
  if (!hasCostableUsage(parsed)) return false;
  const hasCustomRate = [ATTR.customInputRate, ATTR.customOutputRate].some(
    (key) => coerceToNumber(parsed.attrs[key]) !== null,
  );
  if (hasCustomRate) return false;
  const explicitCost = coerceToNumber(parsed.attrs[ATTR.explicitCost]);
  if (explicitCost !== null && explicitCost > 0) return false;
  const model = pricedModelName(parsed);
  return model === "" || findMatchingModelCost(model, staticCosts).length === 0;
};

function guardrailReportedCost(output: unknown): number {
  if (!isRecord(output)) return 0;
  const value = output.cost;
  if (!isRecord(value)) return 0;
  const amount = value.amount;
  const currency = value.currency;
  if (currency === "USD" && typeof amount === "number" && amount > 0) return amount;
  return 0;
}

/**
 * Whether a customer-written cost-rule pattern is safe to run: it compiles and
 * is free of catastrophic backtracking. The tRPC shapes carrying a
 * caller-supplied `regex` refuse one that is not.
 */
export const isSafeCostRegex = (pattern: string): boolean => buildSafeRegex(pattern) !== null;

/**
 * A project's stored cost rules as catalogue rates. A stored rule leaves an unset rate null and
 * the rate shape leaves it absent: the same fact, and a null read as a rate prices at zero.
 */
export function modelCostRatesOf(costs: readonly ModelCost[]): ModelCostRate[] {
  return costs.map((cost) => ({
    model: cost.model,
    regex: cost.regex,
    inputCostPerToken: cost.inputCostPerToken ?? undefined,
    outputCostPerToken: cost.outputCostPerToken ?? undefined,
    cacheReadCostPerToken: cost.cacheReadCostPerToken ?? undefined,
    cacheCreationCostPerToken: cost.cacheCreationCostPerToken ?? undefined,
    cacheCreation1hCostPerToken: cost.cacheCreation1hCostPerToken ?? undefined,
  }));
}

/** The project's own rate for a model, as the attributes the price cascade reads. */
export function customRateAttributesOf({
  model,
  rates,
}: {
  model: string;
  rates: readonly ModelCostRate[];
}): Record<string, number> {
  const [matched] = findMatchingOwnCostRule(model, rates);
  if (!matched) return {};

  return {
    [ATTR.customInputRate]: matched.inputCostPerToken ?? 0,
    [ATTR.customOutputRate]: matched.outputCostPerToken ?? 0,
    ...(matched.cacheReadCostPerToken == null
      ? {}
      : { [ATTR.customCacheReadRate]: matched.cacheReadCostPerToken }),
    ...(matched.cacheCreationCostPerToken == null
      ? {}
      : { [ATTR.customCacheCreationRate]: matched.cacheCreationCostPerToken }),
    ...(matched.cacheCreation1hCostPerToken == null
      ? {}
      : { [ATTR.customCacheCreation1hRate]: matched.cacheCreation1hCostPerToken }),
  };
}

/** The input audio tokens of one call, as the attribute the price cascade reads. */
export function inputAudioUsageAttributesOf(tokens: number): Record<string, number> {
  return tokens > 0 ? { [ATTR.inputAudioTokens]: tokens } : {};
}

/** The cache quantities of one call, as the attributes the price cascade reads. */
export function cacheUsageAttributesOf({
  cacheReadTokens,
  cacheWriteTokens,
  cacheWrite1hTokens = 0,
}: {
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The part of the writes kept for an hour, priced at the hour-long write rate. */
  cacheWrite1hTokens?: number;
}): Record<string, number> {
  return {
    ...(cacheReadTokens > 0 ? { [ATTR.cacheReadTokens]: cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { [ATTR.cacheCreationTokens]: cacheWriteTokens } : {}),
    ...(cacheWrite1hTokens > 0 ? { [ATTR.cacheCreation1hTokens]: cacheWrite1hTokens } : {}),
  };
}
