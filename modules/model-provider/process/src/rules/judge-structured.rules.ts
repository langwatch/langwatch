import { createHash } from "node:crypto";

import {
  cacheUsageAttributesOf,
  customRateAttributesOf,
  estimateModelCost,
  isModelCostUnpriced,
  JUDGE_AUDIO_MEDIA_TYPES,
  type JudgeMediaKind,
  type JudgeMessage,
  type JudgePromptCacheTtl,
  type JudgeUsage,
  type ModelCostRate,
  pickModelMetadata,
} from "@langwatch/model-provider-contract";
import type { LanguageModelUsage, ModelMessage, SystemModelMessage } from "ai";

import type { ExecutionDialect } from "./execution-handle.rules.ts";
import { disjointInputTokensOf, type HourCacheWrites } from "./vercel-provider-usage.rules.ts";

type ProviderOptions = NonNullable<SystemModelMessage["providerOptions"]>;
/** The longest `prompt_cache_key` sent as it is; a longer one is sent as its digest. */
const PROMPT_CACHE_KEY_MAX = 64;

/** The Anthropic cache marker that keeps the prefix for `ttl` (ADR-249). */
function breakpointOf(ttl: JudgePromptCacheTtl): ProviderOptions {
  return { anthropic: { cacheControl: { type: "ephemeral", ttl } } };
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
  const ttl = cache?.dialect === "anthropic_messages" ? cache.ttl : undefined;
  return messages.map((message): ModelMessage => {
    if (message.role === "assistant") return { role: "assistant", content: message.content };
    return {
      role: "user",
      content: message.content.map((part) => {
        if (part.type === "text") {
          const breakpoint =
            ttl && part.cacheBreakpoint ? { providerOptions: breakpointOf(ttl) } : {};
          return { type: "text", text: part.text, ...breakpoint };
        }
        if (part.type === "image")
          return { type: "image", image: part.data, mediaType: part.mediaType };
        return { type: "file", data: part.data, mediaType: part.mediaType };
      }),
    };
  });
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
  return { providerOptions: { [providerKey]: { prompt_cache_key: key } } };
}

/** The prompt of one judge call: system turn, messages and the prompt-cache hints (ADR-249). */
export function judgePromptOf({
  system,
  messages,
  cache,
}: {
  system: string;
  messages: readonly JudgeMessage[];
  cache?: JudgePromptCache;
}): {
  system: string | SystemModelMessage;
  messages: ModelMessage[];
  providerOptions?: ProviderOptions;
} {
  return {
    system: judgeSystemOf({ system, messages, ...(cache ? { cache } : {}) }),
    messages: judgeModelMessagesOf(messages, cache),
    ...promptCacheKeyOptionsOf(cache),
  };
}

/**
 * The media kinds the messages carry that the catalogue says the model cannot read. A model the
 * catalogue does not list is not refused here: the provider answers for it.
 */
export function unreadableMediaKindsOf({
  model,
  messages,
}: {
  model: string;
  messages: readonly JudgeMessage[];
}): JudgeMediaKind[] {
  const metadata = pickModelMetadata(model);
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

/**
 * What the call cost in USD: the project's own rule first, then the catalogue, through the one
 * price cascade spans use.
 */
export function judgeCostOf({
  model,
  usage,
  projectRates,
  catalogueRates,
  cacheWrite1hTokens = 0,
}: {
  model: string;
  usage: JudgeUsage;
  projectRates: readonly ModelCostRate[];
  catalogueRates: readonly ModelCostRate[];
  /** The cache writes that last an hour, priced at that rate (ADR-249). */
  cacheWrite1hTokens?: number;
}): JudgeCost {
  const input = {
    attrs: {
      ...customRateAttributesOf({ model, rates: projectRates }),
      ...cacheUsageAttributesOf({
        cacheReadTokens: usage.cacheReadInputTokens,
        cacheWriteTokens: usage.cacheWriteInputTokens,
        cacheWrite1hTokens: Math.min(cacheWrite1hTokens, usage.cacheWriteInputTokens),
      }),
    },
    model,
    promptTokens: usage.inputTokens,
    completionTokens: usage.outputTokens,
  };
  const reported = Object.values(usage).some((quantity) => quantity > 0);
  if (!reported) return { priced: false, reason: "no_usage" };
  if (isModelCostUnpriced({ input, staticCosts: catalogueRates })) {
    return { priced: false, reason: "unpriced_model" };
  }
  return { priced: true, usd: estimateModelCost(input, catalogueRates) };
}

/** Claude Opus, Sonnet and Haiku from 4.5 on: the models Bedrock gives an hour-long cache. */
const CLAUDE_VERSION = /claude-(?:opus|sonnet|haiku)-(\d+)(?:-(\d)(?:\D|$))?/;

/**
 * The cache writes that last an hour (ADR-249): the provider's own breakdown when it sent one.
 * Without it, an hour was asked for and the route grants it: Anthropic always, Bedrock from
 * Claude 4.5 on, as the gateway decides; any other model keeps the five-minute default.
 */
export function judgeHourCacheWritesOf({
  reported,
  requestedHour,
  model,
  cacheWriteTokens,
}: {
  reported: HourCacheWrites;
  requestedHour: boolean;
  model: string;
  cacheWriteTokens: number;
}): number {
  if (reported.reported) return Math.min(reported.tokens, cacheWriteTokens);
  if (!requestedHour) return 0;
  if (!model.startsWith("bedrock/")) return cacheWriteTokens;
  const match = CLAUDE_VERSION.exec(model);
  const major = Number(match?.[1] ?? 0);
  const minor = Number(match?.[2] ?? 0);
  return major > 4 || (major === 4 && minor >= 5) ? cacheWriteTokens : 0;
}
