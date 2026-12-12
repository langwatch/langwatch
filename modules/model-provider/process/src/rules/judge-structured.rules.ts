import {
  cacheUsageAttributesOf,
  customRateAttributesOf,
  estimateModelCost,
  isModelCostUnpriced,
  type JudgeMediaKind,
  type JudgeMessage,
  type JudgeUsage,
  type ModelCostRate,
  pickModelMetadata,
} from "@langwatch/model-provider-contract";
import type { LanguageModelUsage, ModelMessage } from "ai";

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

/** The SDK's usage as disjoint quantities: input counts only the uncached prompt (ADR-193). */
export function judgeUsageOf(usage: LanguageModelUsage | undefined): JudgeUsage {
  const total = usage?.inputTokens ?? 0;
  const cacheRead = usage?.inputTokenDetails?.cacheReadTokens ?? 0;
  const cacheWrite = usage?.inputTokenDetails?.cacheWriteTokens ?? 0;
  const uncached = usage?.inputTokenDetails?.noCacheTokens ?? total - cacheRead - cacheWrite;
  const isConsistent = uncached >= 0;
  return {
    inputTokens: isConsistent ? uncached : total,
    cacheReadInputTokens: isConsistent ? cacheRead : 0,
    cacheWriteInputTokens: isConsistent ? cacheWrite : 0,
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
