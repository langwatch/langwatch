/** @see modules/model-provider/specs/model-provider-judge-structured.feature */
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleForParameters } from "../../rules/execution-handle.rules.ts";
import type { ProviderStreamPart } from "../../rules/vercel-provider-usage.rules.ts";
import { ChatCacheUsageService } from "../chat-cache-usage.service.ts";

const USAGE = {
  prompt_tokens: 6_394,
  completion_tokens: 20,
  total_tokens: 6_414,
  prompt_tokens_details: {
    cached_tokens: 262,
    cached_read_tokens: 262,
    cached_write_tokens: 6_000,
    cache_write_tokens: 6_000,
  },
};
const PROMPT = [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }];

function modelAnswering(body: string, contentType: string) {
  vi.stubGlobal(
    "fetch",
    async () => new Response(body, { status: 200, headers: { "content-type": contentType } }),
  );
  const model = handleForParameters({
    providerKey: "bedrock",
    model: "bedrock/global.openai.gpt-6-luna",
    parameters: { model: "bedrock/global.openai.gpt-6-luna" },
    executionProxyBaseUrl: "http://nlp.test/go/proxy/v1",
  });
  return ChatCacheUsageService.create().withCacheWrites(model);
}

describe("ChatCacheUsageService", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** @scenario "Cache writes on the chat route are not counted as cache reads" */
  it("splits the written tokens from the read ones in an answer", async () => {
    const answer = { choices: [{ message: { role: "assistant", content: "ok" } }], usage: USAGE };
    const model = modelAnswering(JSON.stringify(answer), "application/json");

    const { usage } = await model.doGenerate({ prompt: PROMPT });

    expect(usage.inputTokens).toEqual({
      total: 6_394,
      noCache: 132,
      cacheRead: 262,
      cacheWrite: 6_000,
    });
  });

  /** @scenario "Cache writes on the chat route are not counted as cache reads" */
  it("splits them in a streamed answer", async () => {
    const chunks = [
      { choices: [{ index: 0, delta: { content: "ok" } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: USAGE },
    ];
    const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
    const { stream } = await modelAnswering(body, "text/event-stream").doStream({ prompt: PROMPT });

    const parts: ProviderStreamPart[] = [];
    for await (const part of stream) parts.push(part);

    expect(parts.find((part) => part.type === "finish")).toMatchObject({
      usage: { inputTokens: { noCache: 132, cacheRead: 262, cacheWrite: 6_000 } },
    });
  });
});
