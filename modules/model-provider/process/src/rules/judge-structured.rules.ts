import { createHash } from "node:crypto";

import {
  cacheUsageAttributesOf,
  customRateAttributesOf,
  estimateModelCost,
  EvaluatorConfigError,
  inputAudioUsageAttributesOf,
  isCodexModel,
  isModelCostUnpriced,
  JUDGE_AUDIO_MEDIA_TYPES,
  type JudgeMediaKind,
  type JudgeMessage,
  type JudgePromptCacheTtl,
  type JudgeUsage,
  type ModelCostRate,
  pickModelMetadata,
  pickServedModelMetadata,
} from "@langwatch/model-provider-contract";
import {
  APICallError,
  type LanguageModelUsage,
  type ModelMessage,
  RetryError,
  type SystemModelMessage,
} from "ai";

import type { ExecutionDialect } from "./execution-handle.rules.ts";
import { runsOnOpenAiChat } from "./judge-verdict-wire.rules.ts";
import { disjointInputTokensOf } from "./vercel-provider-usage.rules.ts";

type ProviderOptions = NonNullable<SystemModelMessage["providerOptions"]>;
/** The longest `prompt_cache_key` sent as it is; a longer one is sent as its digest. */
const PROMPT_CACHE_KEY_MAX = 64;

/** Refuses a judge whose model call has no proxy to go through; Codex is called without it. */
export function refuseMissingNlpService(model: string): void {
  if (isCodexModel(model)) return;
  throw new EvaluatorConfigError(
    "The NLP service is needed for LLM judges, and this LangWatch server runs without it. " +
      "Ask whoever runs the server to add the NLP service.",
    { meta: { reason: "nlp_service_not_configured", model } },
  );
}

/** The Anthropic cache marker that keeps the prefix for `ttl` (ADR-249). */
function breakpointOf(ttl: JudgePromptCacheTtl): ProviderOptions {
  return { anthropic: { cacheControl: { type: "ephemeral", ttl } } };
}

/** The same marker on OpenAI chat completions, whose cache lifetime is not the caller's choice. */
const OPENAI_BREAKPOINT: ProviderOptions = {
  openaiCompatible: { prompt_cache_breakpoint: { mode: "explicit" } },
};

/**
 * Whether the call marks its stable block for OpenAI. The models that bill cache writes (GPT-5.6
 * and later) never read a block back unmarked, unlike the older ones, which refuse the marker.
 */
function marksForOpenAi(cache: JudgePromptCache | undefined): boolean {
  if (cache?.dialect !== "chat" || !cache.ttl || !cache.model.startsWith("openai/")) return false;
  return pickServedModelMetadata(cache.model)?.pricing.inputCacheWritePerToken !== undefined;
}

/** The options a marked text part is sent with for this call's provider; none sends it unmarked. */
function markerOf(cache: JudgePromptCache | undefined): { providerOptions?: ProviderOptions } {
  if (cache?.dialect === "anthropic_messages") {
    return cache.ttl ? { providerOptions: breakpointOf(cache.ttl) } : {};
  }
  return marksForOpenAi(cache) ? { providerOptions: OPENAI_BREAKPOINT } : {};
}

/** What one judge call's prompt-cache request needs to know about the call. */
export type JudgePromptCache = Readonly<{
  dialect: ExecutionDialect;
  /** The model that runs, provider prefixed. */
  model: string;
  key: string;
  /** How long the marked prefix lasts; absent, no cache marker is sent. */
  ttl?: JudgePromptCacheTtl;
}>;

/** The judge messages as AI SDK messages: one part each, media as base64 with its media type. */
export function judgeModelMessagesOf(
  messages: readonly JudgeMessage[],
  cache?: JudgePromptCache,
): ModelMessage[] {
  const marker = markerOf(cache);
  return messages.map((message): ModelMessage => {
    if (message.role === "assistant") return { role: "assistant", content: message.content };
    return {
      role: "user",
      content: message.content.map((part) => {
        if (part.type === "text") {
          return { type: "text", text: part.text, ...(part.cacheBreakpoint ? marker : {}) };
        }
        if (part.type === "image")
          return { type: "image", image: part.data, mediaType: part.mediaType };
        return { type: "file", data: part.data, mediaType: part.mediaType };
      }),
    };
  });
}

/** The turns so far with the marker on the last one, so the next step reads them from the cache. */
export function judgeTurnsMarkedOf({
  messages,
  cache,
}: {
  messages: ModelMessage[];
  cache?: JudgePromptCache;
}): ModelMessage[] {
  const last = messages.at(-1);
  if (cache?.dialect !== "anthropic_messages" || !cache.ttl || !last) return messages;
  return [...messages.slice(0, -1), { ...last, providerOptions: breakpointOf(cache.ttl) }];
}

/**
 * The system turn: on the Messages route it ends in a breakpoint when no part carries one, so the
 * instructions and the verdict tool are still reused.
 */
export function judgeSystemOf({
  system,
  messages,
  cache,
}: {
  system: string;
  messages: readonly JudgeMessage[];
  cache?: JudgePromptCache;
}): string | SystemModelMessage {
  if (cache?.dialect !== "anthropic_messages" || !cache.ttl) return system;
  const marked = messages.some(
    (message) =>
      message.role === "user" &&
      message.content.some((part) => part.type === "text" && part.cacheBreakpoint),
  );
  return marked
    ? system
    : { role: "system", content: system, providerOptions: breakpointOf(cache.ttl) };
}

/** OpenAI routes repeats of one prefix to the same cache by `prompt_cache_key`. */
function promptCacheKeyOptionsOf(cache?: JudgePromptCache): { providerOptions?: ProviderOptions } {
  if (!cache || cache.dialect !== "chat") return {};
  const providerKey = cache.model.split("/")[0];
  if (providerKey !== "openai") return {};
  const key =
    cache.key.length <= PROMPT_CACHE_KEY_MAX
      ? cache.key
      : createHash("sha256").update(cache.key).digest("hex").slice(0, PROMPT_CACHE_KEY_MAX);
  const explicit = marksForOpenAi(cache) ? { prompt_cache_options: { mode: "explicit" } } : {};
  return { providerOptions: { [providerKey]: { prompt_cache_key: key, ...explicit } } };
}

/**
 * Reasoning off on an OpenAI model whose entry can turn it off: OpenAI's chat completions refuse
 * function tools, so the verdict tool, under any other effort. A model that always reasons
 * answers without a tool, and takes the caller's effort where its entry lists it.
 */
function reasoningOptionsOf({
  model,
  effort,
}: {
  model: string;
  effort: string | undefined;
}): ProviderOptions {
  const providerKey = model.split("/")[0] ?? "";
  if (!runsOnOpenAiChat(model)) return {};
  const reasoning = pickServedModelMetadata(model)?.reasoningConfig;
  if (!reasoning) return {};
  if (reasoning.canDisable && reasoning.allowedValues.includes("none")) {
    return { [providerKey]: { reasoningEffort: "none" } };
  }
  if (!reasoning.allowedValues.some((allowed) => allowed === effort)) return {};
  return { [providerKey]: { reasoningEffort: effort } };
}

/** The prompt of one judge call: system turn, messages and the provider hints (ADR-249). */
export function judgePromptOf({
  model,
  system,
  messages,
  cache,
  reasoningEffort,
}: {
  /** The model that runs, provider prefixed. */
  model: string;
  system: string;
  messages: readonly JudgeMessage[];
  cache?: JudgePromptCache;
  reasoningEffort?: string | undefined;
}): {
  system: string | SystemModelMessage;
  messages: ModelMessage[];
  providerOptions?: ProviderOptions;
} {
  const cacheKey = promptCacheKeyOptionsOf(cache).providerOptions ?? {};
  const reasoning = reasoningOptionsOf({ model, effort: reasoningEffort });
  const providerKeys = new Set([...Object.keys(cacheKey), ...Object.keys(reasoning)]);
  const providerOptions: ProviderOptions = Object.fromEntries(
    [...providerKeys].map((key) => [key, { ...cacheKey[key], ...reasoning[key] }]),
  );
  return {
    system: judgeSystemOf({ system, messages, ...(cache ? { cache } : {}) }),
    messages: judgeModelMessagesOf(messages, cache),
    ...(providerKeys.size > 0 ? { providerOptions } : {}),
  };
}

/**
 * The media kinds the messages carry that the catalogue says the model cannot read. A name the
 * customer chose, on Azure or a custom endpoint, is not trusted here: a wrong guess would refuse
 * calls that work today. A model the catalogue does not list is not refused: the provider answers.
 */
export function unreadableMediaKindsOf({
  model,
  messages,
}: {
  model: string;
  messages: readonly JudgeMessage[];
}): JudgeMediaKind[] {
  const metadata = /^(?:azure|custom)\//.test(model)
    ? pickModelMetadata(model)
    : pickServedModelMetadata(model);
  if (!metadata) return [];
  const carried = new Set(
    messages.flatMap((message) =>
      message.role === "user" ? message.content.map((part) => part.type) : [],
    ),
  );
  const unreadable: JudgeMediaKind[] = [];
  if (carried.has("image") && !metadata.supportsImageInput) unreadable.push("image");
  if (carried.has("audio") && !metadata.supportsAudioInput) unreadable.push("audio");
  return unreadable;
}

/** The audio media types in the messages that the execution proxy handle cannot send. */
export function unsendableAudioMediaTypesOf(messages: readonly JudgeMessage[]): string[] {
  const types = messages.flatMap((message) =>
    message.role === "user"
      ? message.content.flatMap((part) =>
          part.type === "audio" && !JUDGE_AUDIO_MEDIA_TYPES.includes(part.mediaType)
            ? [part.mediaType]
            : [],
        )
      : [],
  );
  return [...new Set(types)];
}

/** The SDK's usage as disjoint quantities: input counts only the uncached prompt (ADR-193). */
export function judgeUsageOf(usage: LanguageModelUsage | undefined): JudgeUsage {
  const input = disjointInputTokensOf({
    total: usage?.inputTokens,
    noCache: usage?.inputTokenDetails?.noCacheTokens,
    cacheRead: usage?.inputTokenDetails?.cacheReadTokens,
    cacheWrite: usage?.inputTokenDetails?.cacheWriteTokens,
  });
  return {
    inputTokens: input.uncached,
    cacheReadInputTokens: input.cacheRead,
    cacheWriteInputTokens: input.cacheWrite,
    outputTokens: usage?.outputTokens ?? 0,
    reasoningTokens: usage?.outputTokenDetails?.reasoningTokens ?? 0,
  };
}

/** A priced call, or why it has no price: an unpriced model, or a provider that sent no usage. */
export type JudgeCost =
  | Readonly<{ priced: true; usd: number }>
  | Readonly<{ priced: false; reason: "no_usage" | "unpriced_model" }>;

interface JudgeCostRequest {
  model: string;
  usage: JudgeUsage;
  projectRates: readonly ModelCostRate[];
  catalogueRates: readonly ModelCostRate[];
  /** The audio among the uncached input tokens, priced at the model's audio rate. */
  inputAudioTokens?: number;
  /** The cache writes that last an hour, priced at that rate (ADR-249). */
  cacheWrite1hTokens?: number;
}

/**
 * What the call cost in USD: the project's own rule first, then the catalogue, through the one
 * price cascade spans use. A rule that prices the call below 0 USD is ignored: spend never drops.
 */
export function judgeCostOf(request: JudgeCostRequest): JudgeCost {
  const cost = judgeCostAtRatesOf(request);
  if (cost.priced && cost.usd < 0) return judgeCostAtRatesOf({ ...request, projectRates: [] });
  return cost;
}

/** The call's cost at exactly these rates, a negative project rule included. */
export function judgeCostAtRatesOf({
  model,
  usage,
  projectRates,
  catalogueRates,
  inputAudioTokens = 0,
  cacheWrite1hTokens = 0,
}: JudgeCostRequest): JudgeCost {
  const input = {
    attrs: {
      ...customRateAttributesOf({ model, rates: projectRates }),
      ...inputAudioUsageAttributesOf(inputAudioTokens),
      ...cacheUsageAttributesOf({
        cacheReadTokens: usage.cacheReadInputTokens,
        cacheWriteTokens: usage.cacheWriteInputTokens,
        cacheWrite1hTokens: Math.min(cacheWrite1hTokens, usage.cacheWriteInputTokens),
      }),
    },
    model,
    promptTokens: usage.inputTokens - inputAudioTokens,
    completionTokens: usage.outputTokens,
  };
  const reported = Object.values(usage).some((quantity) => quantity > 0);
  if (!reported) return { priced: false, reason: "no_usage" };
  if (isModelCostUnpriced({ input, staticCosts: catalogueRates })) {
    return { priced: false, reason: "unpriced_model" };
  }
  return { priced: true, usd: estimateModelCost(input, catalogueRates) };
}

/**
 * The temperature a judge call sends: none where the catalogue says the model refuses one; for a
 * deterministic call 0, only where the catalogue says the model accepts one. A model the
 * catalogue does not know keeps the caller's own temperature and gets no deterministic one.
 */
export function judgeTemperatureOptionOf({
  model,
  temperature,
  deterministic,
}: {
  model: string;
  temperature: number | undefined;
  deterministic: boolean | undefined;
}): { temperature?: number } {
  const supported = pickServedModelMetadata(model)?.supportedParameters ?? [];
  const accepts = supported.includes("temperature");
  if (supported.length > 0 && !accepts) return {};
  if (temperature !== undefined) return { temperature };
  return deterministic && accepts ? { temperature: 0 } : {};
}

/**
 * Whether the provider refused the call because the model takes only its default temperature, 1.
 * The catalogue cannot tell for a model it does not know, so the refusal itself is read.
 */
export function isTemperatureRefused(error: unknown): boolean {
  const refusal = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(refusal) || refusal.statusCode !== 400) return false;
  return /temperature/i.test(refusal.message) && /only the default \(1\)/i.test(refusal.message);
}

type SchemaIssue = { path: PropertyKey[]; message: string };

/** The schema issues an error carries, on itself or on a cause up to three levels down. */
function schemaIssuesOf(error: unknown): SchemaIssue[] {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const issues = (current as { issues?: unknown }).issues;
    if (Array.isArray(issues)) return issues as SchemaIssue[];
    current = (current as { cause?: unknown }).cause;
  }
  return [];
}

/**
 * Why the schema refused a verdict: each field and the rule it broke, never the values, which can
 * quote the judged content. Worded as "no verdict", the failure the evaluation records.
 */
export function judgeInvalidVerdictReasonOf(error: unknown): string {
  const issues = schemaIssuesOf(error).map(({ path, message }) => {
    const field = path.map(String).join(".") || "verdict";
    return `${field}: ${clipped({ text: message.split("\n")[0] ?? "", max: 240 })}`;
  });
  const detail = issues.length > 0 ? issues.join("; ") : "the answer did not match the tool schema";
  return `The judge model returned no verdict the tool schema accepts (${clipped({ text: detail, max: 480 })})`;
}

/** `text` cut to `max` characters, so the closing parenthesis survives a caller's bound. */
function clipped({ text, max }: { text: string; max: number }): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}
