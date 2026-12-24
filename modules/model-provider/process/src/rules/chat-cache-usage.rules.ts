/**
 * Cache writes on the chat route. The gateway names them in `cache_write_tokens`, as OpenAI does,
 * and the OpenAI-compatible SDK leaves that field out: a write would be priced as plain input
 * instead of 1.25 times it.
 */
import type { MetadataExtractor } from "@ai-sdk/openai-compatible";
import { z } from "zod";

import type { ProviderCallUsage } from "./vercel-provider-usage.rules.ts";

const METADATA_KEY = "langwatchCacheUsage";

const answerSchema = z.object({
  usage: z.object({
    prompt_tokens_details: z.object({ cache_write_tokens: z.number().positive() }),
  }),
});
const metadataSchema = z.object({ [METADATA_KEY]: z.object({ cacheWrite: z.number() }) });

function metadataOf(body: unknown) {
  const answer = answerSchema.safeParse(body);
  if (!answer.success) return undefined;
  const cacheWrite = answer.data.usage.prompt_tokens_details.cache_write_tokens;
  return { [METADATA_KEY]: { cacheWrite } };
}

/** Keeps the write count of an answer, or of the chunk of a stream that carries the usage. */
export const cacheWriteExtractor: MetadataExtractor = {
  extractMetadata: async ({ parsedBody }) => metadataOf(parsedBody),
  createStreamExtractor: () => {
    let metadata: ReturnType<typeof metadataOf>;
    return {
      processChunk: (chunk) => {
        metadata = metadataOf(chunk) ?? metadata;
      },
      buildMetadata: () => metadata,
    };
  },
};

/** The usage with the kept write count taken out of the uncached input. */
export function splitCacheWrites({
  usage,
  metadata,
}: {
  usage: ProviderCallUsage;
  metadata: unknown;
}): ProviderCallUsage {
  const kept = metadataSchema.safeParse(metadata);
  if (!kept.success) return usage;
  const { cacheWrite } = kept.data[METADATA_KEY];
  const { noCache: uncached } = usage.inputTokens;
  const noCache = uncached === undefined ? undefined : Math.max(uncached - cacheWrite, 0);
  return { ...usage, inputTokens: { ...usage.inputTokens, noCache, cacheWrite } };
}
