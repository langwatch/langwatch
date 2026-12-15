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

/** Hour-long cache writes as the provider reported them, or that it reported no breakdown. */
export type HourCacheWrites = { reported: true; tokens: number } | { reported: false };

/**
 * The hour-long share of a call's cache writes, from the Anthropic usage breakdown
 * (`cache_creation.ephemeral_1h_input_tokens`) the SDK keeps as the raw usage (ADR-249).
 */
export function hourCacheWritesOf(raw: unknown): HourCacheWrites {
  if (typeof raw !== "object" || raw === null || !("cache_creation" in raw)) {
    return { reported: false };
  }
  const breakdown = raw.cache_creation;
  if (typeof breakdown !== "object" || breakdown === null) return { reported: false };
  const hour = "ephemeral_1h_input_tokens" in breakdown ? breakdown.ephemeral_1h_input_tokens : 0;
  return { reported: true, tokens: typeof hour === "number" && hour > 0 ? hour : 0 };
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
    cache_creation_1h_tokens: Math.min(input.cacheWrite, hourWritesOf(usage.raw)),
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
  cache_creation_1h_tokens: 0,
  reasoning_tokens: 0,
};

function hourWritesOf(raw: unknown): number {
  const writes = hourCacheWritesOf(raw);
  return writes.reported ? writes.tokens : 0;
}
