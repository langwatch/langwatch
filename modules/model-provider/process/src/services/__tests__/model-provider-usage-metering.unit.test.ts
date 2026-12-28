/**
 * A platform call through the execution proxy writes its answered usage to the gateway spend
 * ledger, whether generated or streamed, and a ledger refusal never fails the call (ADR-193).
 * @see modules/gateway/specs/gateway-platform-provider-usage.feature
 */
import { generateText, streamText } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";

import { MemoryModelProviderSpendChannel } from "../../channels/memory/memory.model-provider-spend.channel.ts";
import { ModelProviderPlatformSpendHandOffService } from "../model-provider-platform-spend-hand-off.service.ts";
import { ModelProviderUsageMeteringService } from "../model-provider-usage-metering.service.ts";

const USAGE = {
  inputTokens: { total: 1_200, noCache: 1_000, cacheRead: 200, cacheWrite: 0 },
  outputTokens: { total: 80, text: 70, reasoning: 10 },
};

const CALL = {
  projectId: "project-1",
  model: "openai/gpt-5-mini",
  modelProviderId: "mp_openai",
  featureKey: "prompt.create_default",
};

function answering(): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: "text", text: "hello" }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: USAGE,
      warnings: [],
      response: { id: "chatcmpl-1" },
    }),
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "response-metadata", id: "chatcmpl-2" },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "hello" },
          { type: "text-end", id: "t" },
          { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: USAGE },
        ],
      }),
    }),
  });
}

describe("ModelProviderUsageMeteringService", () => {
  /** @scenario A platform feature or playground call through the execution proxy lands on the ledger */
  it("writes a generated call's uncached input, cache reads and output under its project and row", async () => {
    const ledger = MemoryModelProviderSpendChannel.create();
    const metering = ModelProviderUsageMeteringService.create({
      spend: ledger,
      handOff: ModelProviderPlatformSpendHandOffService.create(),
    });

    const { text } = await generateText({
      model: metering.metered(answering(), CALL),
      prompt: "hi",
    });

    expect(text).toBe("hello");
    expect(ledger.recorded).toEqual([
      expect.objectContaining({
        requestId: "platform:prompt.create_default:chatcmpl-1",
        projectId: "project-1",
        model: "openai/gpt-5-mini",
        modelProviderId: "mp_openai",
        requestType: "platform",
        usage: {
          input_tokens: 1_000,
          input_audio_tokens: 0,
          output_tokens: 80,
          cache_read_input_tokens: 200,
          cache_creation_input_tokens: 0,
          cache_creation_1h_tokens: 0,
          reasoning_tokens: 10,
        },
      }),
    ]);
  });

  /** @scenario A platform feature or playground call through the execution proxy lands on the ledger */
  it("writes a streamed call's usage once the stream finishes", async () => {
    const ledger = MemoryModelProviderSpendChannel.create();
    const metering = ModelProviderUsageMeteringService.create({
      spend: ledger,
      handOff: ModelProviderPlatformSpendHandOffService.create(),
    });

    const result = streamText({
      model: metering.metered(answering(), { ...CALL, featureKey: "playground" }),
      prompt: "hi",
    });

    expect(await result.text).toBe("hello");
    expect(ledger.recorded.map((entry) => entry.requestId)).toEqual([
      "platform:playground:chatcmpl-2",
    ]);
  });

  /** @scenario A ledger that cannot take the usage never fails the evaluation */
  it("keeps the answer when the ledger refuses the usage", async () => {
    // Unconnected, the hand-off refuses too; the retry itself is the pipeline test's.
    const metering = ModelProviderUsageMeteringService.create({
      spend: MemoryModelProviderSpendChannel.create({
        answer: () => Promise.reject(new Error("spend pipeline not connected")),
      }),
      handOff: ModelProviderPlatformSpendHandOffService.create(),
    });

    const { text } = await generateText({
      model: metering.metered(answering(), CALL),
      prompt: "hi",
    });

    expect(text).toBe("hello");
  });

  it("hands the model back unchanged when no ledger is composed", () => {
    const model = answering();

    expect(
      ModelProviderUsageMeteringService.create({
        spend: undefined,
        handOff: ModelProviderPlatformSpendHandOffService.create(),
      }).metered(model, CALL),
    ).toBe(model);
  });

  describe("when a Claude call reports its cache writes by lifetime", () => {
    function cachingClaude(cacheCreation: Record<string, number> | undefined) {
      const raw = {
        input_tokens: 100,
        output_tokens: 20,
        cache_creation_input_tokens: 1_000,
        ...(cacheCreation ? { cache_creation: cacheCreation } : {}),
      };
      return new MockLanguageModelV3({
        doGenerate: async () => ({
          content: [{ type: "text", text: "hello" }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 1_100, noCache: 100, cacheRead: 0, cacheWrite: 1_000 },
            outputTokens: { total: 20, text: 20, reasoning: 0 },
            raw,
          },
          warnings: [],
          response: { id: "msg-1" },
        }),
      });
    }

    async function recordedUsage(cacheCreation: Record<string, number> | undefined) {
      const ledger = MemoryModelProviderSpendChannel.create();
      const metering = ModelProviderUsageMeteringService.create({
        spend: ledger,
        handOff: ModelProviderPlatformSpendHandOffService.create(),
      });
      await generateText({
        model: metering.metered(cachingClaude(cacheCreation), {
          ...CALL,
          model: "anthropic/claude-sonnet-4-5",
        }),
        prompt: "hi",
      });
      return ledger.recorded[0]?.usage;
    }

    /** @scenario A platform call's hour-long cache writes land on the ledger apart */
    it("counts the hour-long writes inside the cache writes", async () => {
      const usage = await recordedUsage({
        ephemeral_5m_input_tokens: 0,
        ephemeral_1h_input_tokens: 1_000,
      });

      expect(usage).toMatchObject({
        cache_creation_input_tokens: 1_000,
        cache_creation_1h_tokens: 1_000,
      });
    });

    /** @scenario A platform call's hour-long cache writes land on the ledger apart */
    it("counts none for five-minute writes or a usage with no breakdown", async () => {
      const fiveMinutes = await recordedUsage({
        ephemeral_5m_input_tokens: 1_000,
        ephemeral_1h_input_tokens: 0,
      });
      const noBreakdown = await recordedUsage(undefined);

      expect(fiveMinutes).toMatchObject({ cache_creation_1h_tokens: 0 });
      expect(noBreakdown).toMatchObject({ cache_creation_1h_tokens: 0 });
    });
  });

  describe("given the project's own cost rule for the call's model (10986)", () => {
    const RULE = {
      model: "acme/in-house-judge",
      regex: "^acme/in-house-judge$",
      inputCostPerToken: 3.5e-6,
      outputCostPerToken: 1e-5,
      cacheReadCostPerToken: 1e-6,
    };

    async function recordedFor(call: Parameters<ModelProviderUsageMeteringService["metered"]>[1]) {
      const ledger = MemoryModelProviderSpendChannel.create();
      const metering = ModelProviderUsageMeteringService.create({
        spend: ledger,
        handOff: ModelProviderPlatformSpendHandOffService.create(),
      });
      await generateText({ model: metering.metered(answering(), call), prompt: "hi" });
      return ledger.recorded[0];
    }

    /** @scenario A platform call priced by the project's own cost rule carries that price to the ledger */
    it("carries the rule's price for the uncached input, cache reads and output", async () => {
      const entry = await recordedFor({
        ...CALL,
        model: "acme/in-house-judge",
        projectRates: [RULE],
      });

      // 1,000 x 3.5e-6 + 200 x 1e-6 + 80 x 1e-5 = 0.0045 USD.
      expect(entry?.projectPrice).toEqual({
        costNanoUsd: 4_500_000,
        rateVersion: "project-cost-rule",
      });
    });

    /** @scenario A platform call priced by the project's own cost rule carries that price to the ledger */
    it("carries no price when no project rule matches the model", async () => {
      const entry = await recordedFor({ ...CALL, projectRates: [RULE] });

      expect(entry).toBeDefined();
      expect(entry?.projectPrice).toBeUndefined();
    });

    /** @scenario A project cost rule that would price a call below zero leaves it at the list price */
    it("carries no price when the rule would price the call below zero", async () => {
      const entry = await recordedFor({
        ...CALL,
        model: "acme/in-house-judge",
        projectRates: [{ ...RULE, inputCostPerToken: -0.000003 }],
      });

      expect(entry).toBeDefined();
      expect(entry?.projectPrice).toBeUndefined();
    });

    /** @scenario A platform call priced by the project's own cost rule carries that price to the ledger */
    it("carries the rule's price for an embeddings call's tokens", async () => {
      const ledger = MemoryModelProviderSpendChannel.create();
      const metering = ModelProviderUsageMeteringService.create({
        spend: ledger,
        handOff: ModelProviderPlatformSpendHandOffService.create(),
      });

      await metering.recordEmbeddings({
        call: { ...CALL, model: "acme/in-house-judge", projectRates: [RULE] },
        tokens: 10_000,
        startedAt: 0,
      });

      expect(ledger.recorded[0]?.projectPrice).toEqual({
        costNanoUsd: 35_000_000,
        rateVersion: "project-cost-rule",
      });
    });
  });
});
