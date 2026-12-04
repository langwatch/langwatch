/**
 * Platform features call the platform model on LangWatch's own key, under an hourly cap.
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { MemoryModelProviderRateLimitRepository } from "../../repositories/memory/memory.model-provider-rate-limit.repository.ts";
import { PlatformProviderChainService } from "../platform-provider-chain.service.ts";
import { PlatformStructuredGenerationService } from "../platform-structured-generation.service.ts";

const answerSchema = z.object({ decision: z.enum(["allow", "refuse", "unsure"]) });

type SeenRequest = { headers: IncomingHttpHeaders; body: Record<string, unknown> };

/** The execution proxy's stand-in: answers each chat completion with `content`, or never. */
async function proxy({ content, hang = false }: { content: string; hang?: boolean }) {
  const seen: SeenRequest[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
      });
      if (hang) return;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion",
          created: 1,
          model: "claude-haiku-5-5",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return {
    seen,
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/go/proxy/v1`,
  };
}

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function service({
  baseUrl,
  anthropicKey = "sk-ant-platform",
  limiter = MemoryModelProviderRateLimitRepository.create(),
}: {
  baseUrl: string;
  /** Null: the platform holds no Anthropic key. */
  anthropicKey?: string | null;
  limiter?: MemoryModelProviderRateLimitRepository;
}) {
  return PlatformStructuredGenerationService.create({
    platformChain: PlatformProviderChainService.create().with(
      "anthropic",
      anthropicKey ?? undefined,
    ),
    environment: { ANTHROPIC_BASE_URL: "http://llm.example.test/v1" },
    executionProxyBaseUrl: baseUrl,
    nlpInternalSecret: undefined,
    limiter,
  });
}

const ASK = {
  featureKey: "signup.screening",
  system: "Decide.",
  prompt: "{}",
  schema: answerSchema,
  timeoutMs: 2_000,
} as const;

describe("PlatformStructuredGenerationService", () => {
  describe("when the platform holds the role's provider key", () => {
    /** @scenario "The decision model runs on the platform's own key, the FAST platform model and no project" */
    it("calls the FAST platform model through the execution proxy with the platform key and base URL", async () => {
      const { seen, baseUrl } = await proxy({ content: '{"decision":"allow"}' });

      const result = await service({ baseUrl }).generate(ASK);

      expect(result).toEqual({
        outcome: "answered",
        object: { decision: "allow" },
        model: "anthropic/claude-haiku-5-5",
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.headers["x-litellm-api_key"]).toBe("sk-ant-platform");
      expect(seen[0]?.headers["x-litellm-api_base"]).toBe("http://llm.example.test");
      expect(seen[0]?.headers["x-litellm-model"]).toBe("anthropic/claude-haiku-5-5");
      expect(seen[0]?.body.model).toBe("anthropic/claude-haiku-5-5");
    });

    it("throws without retrying when the provider fails", async () => {
      const { seen, baseUrl } = await proxy({ content: "not json" });

      await expect(service({ baseUrl }).generate(ASK)).rejects.toBeInstanceOf(Error);
      expect(seen).toHaveLength(1);
    });

    it("throws once the timeout passes on a provider that never answers", async () => {
      const { baseUrl } = await proxy({ content: "", hang: true });
      const started = performance.now();

      await expect(
        service({ baseUrl }).generate({ ...ASK, timeoutMs: 100 }),
      ).rejects.toBeInstanceOf(Error);
      expect(performance.now() - started).toBeLessThan(1_500);
    });
  });

  describe("when the feature's hourly cap is spent", () => {
    /** @scenario "The decision model's calls are capped per hour" */
    it("answers capped without calling the provider past 600 calls in the hour", async () => {
      const { seen, baseUrl } = await proxy({ content: '{"decision":"unsure"}' });
      const generation = service({ baseUrl });
      for (let call = 0; call < 600; call++) await generation.generate(ASK);

      await expect(generation.generate(ASK)).resolves.toEqual({ outcome: "capped" });
      expect(seen).toHaveLength(600);
    }, 30_000);
  });

  describe("when the platform holds no key for the role's provider", () => {
    /** @scenario "Without a platform key the decision model is unavailable and nothing is called" */
    it("answers unavailable and calls nothing", async () => {
      const { seen, baseUrl } = await proxy({ content: '{"decision":"allow"}' });

      await expect(service({ baseUrl, anthropicKey: null }).generate(ASK)).resolves.toEqual({
        outcome: "unavailable",
      });
      expect(seen).toHaveLength(0);
    });
  });

  it("refuses a key no platform feature declares", async () => {
    const { seen, baseUrl } = await proxy({ content: '{"decision":"allow"}' });

    await expect(
      service({ baseUrl }).generate({ ...ASK, featureKey: "traces.ai_search" }),
    ).rejects.toThrow(/not a platform feature/);
    expect(seen).toHaveLength(0);
  });
});
