import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
import type { wrapLanguageModel } from "ai";
import { z } from "zod";

/** A provider model the middleware can wrap; `ai` re-exports no name for it. */
export type MeterableModel = Parameters<typeof wrapLanguageModel>[0]["model"];
/** The usage one answered call reports. */
export type ProviderCallUsage = Awaited<ReturnType<MeterableModel["doGenerate"]>>["usage"];
/** One part of a streamed answer. */
export type ProviderStreamPart =
  Awaited<ReturnType<MeterableModel["doStream"]>>["stream"] extends ReadableStream<infer Part>
    ? Part
    : never;

/** The token quantities a chat call reports, as the ledger names them. */
export type ChatCallQuantities = Required<
  Pick<
    GatewayProviderUsage["usage"],
    | "input_tokens"
    | "input_audio_tokens"
    | "output_tokens"
    | "cache_read_input_tokens"
    | "cache_creation_input_tokens"
    | "cache_creation_1h_tokens"
    | "reasoning_tokens"
  >
>;

/**
 * A call's prompt split into disjoint uncached, cache read and cache write counts. A split that
 * does not add up (a negative remainder) counts the whole prompt as uncached.
 */
export function disjointInputTokensOf(input: {
  total: number | undefined;
  noCache: number | undefined;
  cacheRead: number | undefined;
  cacheWrite: number | undefined;
}): { uncached: number; cacheRead: number; cacheWrite: number } {
  const total = input.total ?? 0;
  const cacheRead = input.cacheRead ?? 0;
  const cacheWrite = input.cacheWrite ?? 0;
  const uncached = input.noCache ?? total - cacheRead - cacheWrite;
  if (uncached < 0) return { uncached: total, cacheRead: 0, cacheWrite: 0 };
  return { uncached, cacheRead, cacheWrite };
}

/**
 * The hour-long share of a call's cache writes, from the Anthropic usage breakdown
 * (`cache_creation.ephemeral_1h_input_tokens`) the SDK keeps as the raw usage (ADR-249). Every
 * route that can grant an hour reports the breakdown; without one, no write lasted an hour.
 */
export function hourCacheWritesOf(raw: unknown): number {
  if (typeof raw !== "object" || raw === null || !("cache_creation" in raw)) return 0;
  const breakdown = raw.cache_creation;
  if (typeof breakdown !== "object" || breakdown === null) return 0;
  const hour = "ephemeral_1h_input_tokens" in breakdown ? breakdown.ephemeral_1h_input_tokens : 0;
  return typeof hour === "number" && hour > 0 ? hour : 0;
}

const audioPromptSchema = z.object({
  usage: z.object({
    prompt_tokens_details: z.object({ audio_tokens: z.number().positive() }),
  }),
});

/**
 * The audio share of a call's uncached prompt, read from the answer's own body: the OpenAI SDK
 * drops `prompt_tokens_details.audio_tokens` from the usage it hands back, the raw one included.
 * An answer that reports none prices every input token alike.
 */
export function inputAudioTokensOf({
  responseBody,
  uncached,
}: {
  responseBody: unknown;
  uncached: number;
}): number {
  const body = audioPromptSchema.safeParse(responseBody);
  return body.success ? Math.min(body.data.usage.prompt_tokens_details.audio_tokens, uncached) : 0;
}

/**
 * The ledger quantities of one answered call: input counts only the uncached prompt (ADR-193),
 * and its audio apart, which has a rate of its own. A streamed call has no body to read it from.
 */
export function vercelSpendUsageOf({
  usage,
  responseBody,
}: {
  usage: ProviderCallUsage | undefined;
  responseBody?: unknown;
}): ChatCallQuantities {
  if (!usage) return NO_QUANTITIES;
  const input = disjointInputTokensOf(usage.inputTokens);
  const audio = inputAudioTokensOf({ responseBody, uncached: input.uncached });
  return {
    input_tokens: input.uncached - audio,
    input_audio_tokens: audio,
    output_tokens: usage.outputTokens.total ?? 0,
    cache_read_input_tokens: input.cacheRead,
    cache_creation_input_tokens: input.cacheWrite,
    cache_creation_1h_tokens: Math.min(input.cacheWrite, hourCacheWritesOf(usage.raw)),
    reasoning_tokens: usage.outputTokens.reasoning ?? 0,
  };
}

/** Whether the call billed anything; a zero answer writes no ledger row. */
export function isBilledUsage(quantities: ChatCallQuantities): boolean {
  return Object.values(quantities).some((quantity) => quantity > 0);
}

const NO_QUANTITIES: ChatCallQuantities = {
  input_tokens: 0,
  input_audio_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_creation_1h_tokens: 0,
  reasoning_tokens: 0,
};
