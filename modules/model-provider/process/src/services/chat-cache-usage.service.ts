import { type LanguageModelMiddleware, wrapLanguageModel } from "ai";

import { splitCacheWrites } from "../rules/chat-cache-usage.rules.ts";
import type { MeterableModel, ProviderStreamPart } from "../rules/vercel-provider-usage.rules.ts";

const SPLIT_CACHE_WRITES: LanguageModelMiddleware = {
  specificationVersion: "v3",
  wrapGenerate: async ({ doGenerate }) => {
    const result = await doGenerate();
    const { usage, providerMetadata: metadata } = result;
    return { ...result, usage: splitCacheWrites({ usage, metadata }) };
  },
  wrapStream: async ({ doStream }) => {
    const result = await doStream();
    const split = new TransformStream<ProviderStreamPart, ProviderStreamPart>({
      transform: (part, controller) => {
        if (part.type !== "finish") return controller.enqueue(part);
        const { usage, providerMetadata: metadata } = part;
        controller.enqueue({ ...part, usage: splitCacheWrites({ usage, metadata }) });
      },
    });
    return { ...result, stream: result.stream.pipeThrough(split) };
  },
};

/** Reports a chat model's cache writes apart from its cache reads, for the price and the ledger. */
export class ChatCacheUsageService {
  static create(): ChatCacheUsageService {
    return new ChatCacheUsageService();
  }

  private constructor() {}

  withCacheWrites(model: MeterableModel): MeterableModel {
    return wrapLanguageModel({ model, middleware: SPLIT_CACHE_WRITES });
  }
}
