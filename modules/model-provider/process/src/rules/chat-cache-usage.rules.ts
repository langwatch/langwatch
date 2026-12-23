/**
 * Cache writes on the chat route. The gateway answers `cached_tokens` as reads and writes together
 * and names the writes in `cached_write_tokens`, which the OpenAI-compatible SDK leaves out: a
 * write would be priced as a read, a tenth of its price instead of 1.25 times it.
 */
import type { MetadataExtractor } from "@ai-sdk/openai-compatible";
import { z } from "zod";

import type { ProviderCallUsage } from "./vercel-provider-usage.rules.ts";

const METADATA_KEY = "langwatchCacheUsage";

const answerSchema = z.object({
  usage: z.object({
    prompt_tokens_details: z.object({ cached_write_tokens: z.number().positive() }),
  }),
});
const metadataSchema = z.object({ [METADATA_KEY]: z.object({ cacheWrite: z.number() }) });

function metadataOf(body: unknown) {
  const answer = answerSchema.safeParse(body);
  if (!answer.success) return undefined;
  const cacheWrite = answer.data.usage.prompt_tokens_details.cached_write_tokens;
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

/** The usage with the kept write count taken out of the reads. */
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
  const cacheRead = Math.max((usage.inputTokens.cacheRead ?? 0) - cacheWrite, 0);
  return { ...usage, inputTokens: { ...usage.inputTokens, cacheRead, cacheWrite } };
}
