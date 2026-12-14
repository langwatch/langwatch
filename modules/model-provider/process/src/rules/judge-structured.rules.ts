import {
  cacheUsageAttributesOf,
  customRateAttributesOf,
  estimateModelCost,
  isModelCostUnpriced,
  JUDGE_AUDIO_MEDIA_TYPES,
  type JudgeMediaKind,
  type JudgeMessage,
  type JudgeUsage,
  type ModelCostRate,
  pickModelMetadata,
} from "@langwatch/model-provider-contract";
import type { LanguageModelUsage, ModelMessage } from "ai";

import { disjointInputTokensOf } from "./vercel-provider-usage.rules.ts";

/** The judge messages as AI SDK messages: one part each, media as base64 with its media type. */
export function judgeModelMessagesOf(messages: readonly JudgeMessage[]): ModelMessage[] {
  return messages.map((message): ModelMessage => {
    if (message.role === "assistant") return { role: "assistant", content: message.content };
    return {
      role: "user",
      content: message.content.map((part) => {
        if (part.type === "text") return { type: "text", text: part.text };
        if (part.type === "image")
          return { type: "image", image: part.data, mediaType: part.mediaType };
        return { type: "file", data: part.data, mediaType: part.mediaType };
      }),
    };
  });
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
}: {
  model: string;
  usage: JudgeUsage;
  projectRates: readonly ModelCostRate[];
  catalogueRates: readonly ModelCostRate[];
}): JudgeCost {
  const input = {
    attrs: {
      ...customRateAttributesOf({ model, rates: projectRates }),
      ...cacheUsageAttributesOf({
        cacheReadTokens: usage.cacheReadInputTokens,
        cacheWriteTokens: usage.cacheWriteInputTokens,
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
