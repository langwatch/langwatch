import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
import type { wrapLanguageModel } from "ai";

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
type ChatCallQuantities = Required<
  Pick<
    GatewayProviderUsage["usage"],
    | "input_tokens"
    | "output_tokens"
    | "cache_read_input_tokens"
    | "cache_creation_input_tokens"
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

/** The ledger quantities of one answered call: input counts only the uncached prompt (ADR-193). */
export function vercelSpendUsageOf(usage: ProviderCallUsage | undefined): ChatCallQuantities {
  if (!usage) return NO_QUANTITIES;
  const input = disjointInputTokensOf(usage.inputTokens);
  return {
    input_tokens: input.uncached,
    output_tokens: usage.outputTokens.total ?? 0,
    cache_read_input_tokens: input.cacheRead,
    cache_creation_input_tokens: input.cacheWrite,
    reasoning_tokens: usage.outputTokens.reasoning ?? 0,
  };
}

/** Whether the call billed anything; a zero answer writes no ledger row. */
export function isBilledUsage(quantities: ChatCallQuantities): boolean {
  return Object.values(quantities).some((quantity) => quantity > 0);
}

const NO_QUANTITIES: ChatCallQuantities = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  reasoning_tokens: 0,
};
